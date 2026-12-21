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
const POLL_MS = 100;
const QUEUE_FULL_MESSAGE = "System sedang mengantri penuh, coba lagi sebentar.";

function state() {
  if (!globalThis[SCOPE]) {
    globalThis[SCOPE] = { window: [], active: 0, waiters: 0 };
  }
  return globalThis[SCOPE];
}

function prune(st, now) {
  while (st.window.length > 0 && now - st.window[0] >= WINDOW_MS) st.window.shift();
}

export function getQueueSnapshot() {
  const st = state();
  prune(st, Date.now());
  return {
    limitPerMinute: MAX_PER_MINUTE,
    usedLastMinute: st.window.length,
    active: st.active,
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

/** Wait for a slot. Returns a release function, or null when the queue is full. */
async function acquire(signal) {
  const st = state();
  const started = Date.now();
  let queued = false;
  try {
    for (;;) {
      prune(st, Date.now());
      if (st.window.length < MAX_PER_MINUTE && st.active < MAX_CONCURRENCY) {
        if (queued) {
          queued = false;
          st.waiters = Math.max(0, st.waiters - 1);
        }
        st.window.push(Date.now());
        st.active += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          st.active = Math.max(0, st.active - 1);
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

// Release the slot only when the response body has been fully streamed (or
// cancelled), so streaming requests keep counting as in-flight.
function wrapBody(body, release) {
  const reader = body.getReader();
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    release();
  };
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          finish();
        } else {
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
 * until the response body finishes.
 */
export async function withRequestSlot({ signal } = {}, fn) {
  let release;
  try {
    release = await acquire(signal);
  } catch (error) {
    if (error?.name === "AbortError") return new Response(null, { status: 499 });
    throw error;
  }
  if (!release) return queueFullResponse();

  try {
    const result = await fn();
    if (result instanceof Response && result.body) {
      return new Response(wrapBody(result.body, release), {
        status: result.status,
        statusText: result.statusText,
        headers: result.headers,
      });
    }
    release();
    return result;
  } catch (error) {
    release();
    throw error;
  }
}
