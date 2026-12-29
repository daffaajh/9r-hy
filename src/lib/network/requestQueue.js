// Global admission queue for API requests.
//
// Goal: accept many requests (same or different providers) without letting the
// server be flooded. At most REQUEST_LIMIT_PER_MINUTE requests per rolling
// minute and REQUEST_MAX_CONCURRENCY in flight; the rest wait in a queue. Only
// when the queue is full (or the wait is too long) the caller gets a
// "System sedang mengantri" error instead of being processed.
//
// State lives on globalThis so every Next.js chunk shares it.

const SCOPE = "__requestQueueState";
const WINDOW_MS = 60_000;

const MAX_PER_MINUTE = Math.max(1, Number(process.env.REQUEST_LIMIT_PER_MINUTE) || 60);
const MAX_CONCURRENCY = Math.max(1, Number(process.env.REQUEST_MAX_CONCURRENCY) || 32);
const MAX_QUEUE = Math.max(0, Number(process.env.REQUEST_QUEUE_MAX) || 200);
const MAX_WAIT_MS = Math.max(1000, Number(process.env.REQUEST_QUEUE_MAX_WAIT_MS) || 60_000);
const SLOT_IDLE_TIMEOUT_MS = Math.max(15_000, Number(process.env.REQUEST_SLOT_IDLE_TIMEOUT_MS) || 120_000);
const SLOT_MAX_LEASE_MS = Math.max(60_000, Number(process.env.REQUEST_SLOT_MAX_LEASE_MS) || 600_000);
const POLL_MS = 100;
const QUEUE_FULL_MESSAGE = "System sedang mengantri penuh, coba lagi sebentar.";

function state() {
  if (!globalThis[SCOPE]) {
    globalThis[SCOPE] = { window: [], leases: new Map(), nextLeaseId: 1, waiters: 0 };
  }
  const st = globalThis[SCOPE];
  // Migrate state shape cleanly if hot-reloaded over an older globalThis object
  if (!(st.leases instanceof Map)) {
    st.leases = new Map();
    st.nextLeaseId = 1;
  }
  return st;
}

function prune(st, now) {
  while (st.window.length > 0 && now - st.window[0] >= WINDOW_MS) st.window.shift();
  for (const [id, lease] of st.leases.entries()) {
    if (now - lease.lastActivityAt >= SLOT_IDLE_TIMEOUT_MS || now - lease.acquiredAt >= SLOT_MAX_LEASE_MS) {
      st.leases.delete(id);
    }
  }
}

export function getQueueSnapshot() {
  const st = state();
  prune(st, Date.now());
  return {
    limitPerMinute: MAX_PER_MINUTE,
    usedLastMinute: st.window.length,
    active: st.leases.size,
    waiting: st.waiters,
    maxConcurrency: MAX_CONCURRENCY,
    maxQueue: MAX_QUEUE,
  };
}

function queueFullResponse() {
  return new Response(
    JSON.stringify({ error: { message: QUEUE_FULL_MESSAGE, type: "queue_full", code: "queue_full", queue: getQueueSnapshot() } }),
    { status: 503, headers: { "Content-Type": "application/json", "Retry-After": "5" } }
  );
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("The operation was aborted.", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

/** Wait for a slot. Returns `{ release, touch }`, or null when the queue is full. */
async function acquire(signal) {
  const st = state();
  const started = Date.now();
  let queued = false;
  try {
    for (;;) {
      const now = Date.now();
      prune(st, now);
      if (st.window.length < MAX_PER_MINUTE && st.leases.size < MAX_CONCURRENCY) {
        if (queued) {
          queued = false;
          st.waiters = Math.max(0, st.waiters - 1);
        }
        st.window.push(now);
        const leaseId = st.nextLeaseId++;
        const lease = { acquiredAt: now, lastActivityAt: now };
        st.leases.set(leaseId, lease);
        let released = false;
        return {
          release: () => {
            if (released) return;
            released = true;
            st.leases.delete(leaseId);
          },
          touch: () => {
            if (!released) lease.lastActivityAt = Date.now();
          },
        };
      }
      if (!queued) {
        if (st.waiters >= MAX_QUEUE) return null;
        st.waiters += 1;
        queued = true;
      }
      if (Date.now() - started >= MAX_WAIT_MS) return null;
      await sleep(POLL_MS, signal);
    }
  } finally {
    if (queued) st.waiters = Math.max(0, st.waiters - 1);
  }
}

// Release the slot when the response body finishes, errors, is cancelled, OR
// the client aborts the connection — so abandoned streams can never leak slots.
function wrapBody(body, release, touch, signal) {
  const reader = body.getReader();
  let finished = false;
  const onAbort = () => {
    finish();
    reader.cancel("client_aborted").catch(() => {});
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    signal?.removeEventListener?.("abort", onAbort);
    release();
  };
  if (signal?.aborted) {
    onAbort();
  } else {
    signal?.addEventListener?.("abort", onAbort, { once: true });
  }
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          finish();
        } else {
          touch();
          controller.enqueue(value);
        }
      } catch (error) {
        controller.error(error);
        finish();
      }
    },
    async cancel(reason) {
      finish();
      await reader.cancel(reason).catch(() => {});
    },
  });
}

/**
 * Run `fn` inside the admission queue. Streams are supported: the slot is held
 * until the response body finishes, the client disconnects, or the lease expires.
 */
export async function withRequestSlot({ signal } = {}, fn) {
  let slot;
  try {
    slot = await acquire(signal);
  } catch (error) {
    if (error?.name === "AbortError") return new Response(null, { status: 499 });
    throw error;
  }
  if (!slot) return queueFullResponse();

  const { release, touch } = slot;
  const onAbortDuringFn = () => release();
  signal?.addEventListener?.("abort", onAbortDuringFn, { once: true });

  try {
    const result = await fn();
    signal?.removeEventListener?.("abort", onAbortDuringFn);
    if (result instanceof Response && result.body) {
      touch();
      return new Response(wrapBody(result.body, release, touch, signal), {
        status: result.status,
        statusText: result.statusText,
        headers: result.headers,
      });
    }
    release();
    return result;
  } catch (error) {
    signal?.removeEventListener?.("abort", onAbortDuringFn);
    release();
    throw error;
  }
}
