"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { ModelSelectModal } from "@/shared/components";

const STARTER_PROMPTS = [
  {
    label: "Latency & routing",
    prompt: "Explain in 3 concise sentences why low proxy latency matters for an AI gateway.",
  },
  {
    label: "Code review",
    prompt: "Write a clean JavaScript async retry helper with exponential backoff and jitter.",
  },
  {
    label: "SQL optimization",
    prompt: "What are the top 3 SQLite PRAGMA settings for high-concurrency read/write workloads?",
  },
  {
    label: "Compare reasoning",
    prompt: "Design a minimal rate-limiter using a token bucket algorithm and explain its edge cases.",
  },
];

function createAssistantSlot(model) {
  return {
    model,
    content: "",
    reasoning: "",
    running: true,
    status: null,
    ttftMs: null,
    totalMs: null,
    promptTokens: 0,
    completionTokens: 0,
    tokPerSec: null,
    edge: null,
    error: "",
  };
}

function buildHistoryForSlot(turns, slotKey, systemPrompt, newUserText) {
  const messages = [];
  if (systemPrompt.trim()) {
    messages.push({ role: "system", content: systemPrompt.trim() });
  }
  for (const turn of turns) {
    if (turn.role === "user") {
      messages.push({ role: "user", content: turn.content });
    } else if (turn.role === "assistant") {
      if (turn.content && !turn.error) {
        messages.push({ role: "assistant", content: turn.content });
      }
    } else if (turn.role === "compare") {
      const target = slotKey === "b" ? turn.b : turn.a;
      const fallback = slotKey === "b" ? turn.a : turn.b;
      const text = target?.content && !target.error ? target.content : fallback?.content;
      if (text) {
        messages.push({ role: "assistant", content: text });
      }
    }
  }
  messages.push({ role: "user", content: newUserText });
  return messages;
}

export default function PlaygroundPage() {
  const [models, setModels] = useState(["9r/auto"]);
  const [combos, setCombos] = useState([]);
  const [activeProviders, setActiveProviders] = useState([]);
  const [modelAliases, setModelAliases] = useState({});
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  const [modelA, setModelA] = useState("9r/auto");
  const [modelB, setModelB] = useState("");
  const [compareMode, setCompareMode] = useState(false);
  const [pickerTarget, setPickerTarget] = useState(null); // "A" | "B" | null

  const [showSettings, setShowSettings] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState("");
  const [maxTokens, setMaxTokens] = useState("1024");
  const [temperature, setTemperature] = useState("0.7");

  const [turns, setTurns] = useState([]);
  const [input, setInput] = useState("");
  const [copiedKey, setCopiedKey] = useState(null);

  const controllersRef = useRef([]);
  const defaultApiKeyRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const bottomAnchorRef = useRef(null);
  const textareaRef = useRef(null);
  const copyTimerRef = useRef(null);

  const comboNameSet = useMemo(() => new Set(combos.map((c) => c.name)), [combos]);

  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      try {
        // Step 1: Fetch default API key FIRST so /v1/models is authorized on remote HTTPS
        let apiKey = null;
        try {
          const keyRes = await fetch("/api/keys/default", { cache: "no-store" });
          if (keyRes.ok) {
            const keyData = await keyRes.json();
            if (keyData?.key) {
              apiKey = keyData.key;
              defaultApiKeyRef.current = keyData.key;
            }
          }
        } catch {
          // Proceed without key if unavailable
        }

        const modelHeaders = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

        // Step 2: Fetch /v1/models (authorized) + combos + providers + aliases in parallel
        const [modelsRes, combosRes, providersRes, aliasesRes] = await Promise.allSettled([
          fetch("/v1/models", { cache: "no-store", headers: modelHeaders }),
          fetch("/api/combos", { cache: "no-store" }),
          fetch("/api/providers", { cache: "no-store" }),
          fetch("/api/models/alias", { cache: "no-store" }),
        ]);

        if (cancelled) return;

        let v1ModelIds = [];
        if (modelsRes.status === "fulfilled" && modelsRes.value.ok) {
          const data = await modelsRes.value.json().catch(() => ({}));
          if (Array.isArray(data?.data)) {
            v1ModelIds = data.data.map((m) => m.id).filter(Boolean);
          }
        }

        let comboList = [];
        if (combosRes.status === "fulfilled" && combosRes.value.ok) {
          const data = await combosRes.value.json().catch(() => ({}));
          if (Array.isArray(data?.combos)) {
            comboList = data.combos.filter((c) => c?.name);
          }
        }

        let connectionList = [];
        if (providersRes.status === "fulfilled" && providersRes.value.ok) {
          const data = await providersRes.value.json().catch(() => ({}));
          if (Array.isArray(data?.connections)) {
            connectionList = data.connections;
          }
        }

        let aliasMap = {};
        if (aliasesRes.status === "fulfilled" && aliasesRes.value.ok) {
          const data = await aliasesRes.value.json().catch(() => ({}));
          if (data?.aliases && typeof data.aliases === "object") {
            aliasMap = data.aliases;
          }
        }

        if (cancelled) return;

        const mergedSet = new Set(["9r/auto"]);
        for (const c of comboList) mergedSet.add(c.name);
        for (const id of v1ModelIds) mergedSet.add(id);
        const mergedList = Array.from(mergedSet);

        setCombos(comboList);
        setActiveProviders(connectionList);
        setModelAliases(aliasMap);
        setModels(mergedList);

        const defaultB =
          comboList.find((c) => c.name !== "9r/auto")?.name ||
          mergedList.find((id) => id !== "9r/auto") ||
          "9r/auto";
        setModelB((prev) => prev || defaultB);
      } finally {
        if (!cancelled) setLoadingCatalog(false);
      }
    };

    bootstrap();

    return () => {
      cancelled = true;
      for (const ctrl of controllersRef.current) ctrl.abort();
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const isRunning = useMemo(
    () =>
      turns.some(
        (t) =>
          (t.role === "assistant" && t.running) ||
          (t.role === "compare" && (t.a.running || t.b.running))
      ),
    [turns]
  );

  // Smooth auto-scroll when new tokens or messages arrive
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 180 || isRunning) {
      bottomAnchorRef.current?.scrollIntoView({ behavior: isRunning ? "auto" : "smooth", block: "end" });
    }
  }, [turns, isRunning]);

  // Auto-resize composer textarea
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`;
  }, [input]);

  const updateSlot = (turnId, slotKey, updater) => {
    setTurns((prev) =>
      prev.map((turn) => {
        if (turn.id !== turnId) return turn;
        if (turn.role === "assistant") {
          const next = typeof updater === "function" ? updater(turn) : { ...turn, ...updater };
          return { ...turn, ...next };
        }
        if (turn.role === "compare" && (slotKey === "a" || slotKey === "b")) {
          const current = turn[slotKey];
          const next = typeof updater === "function" ? updater(current) : { ...current, ...updater };
          return { ...turn, [slotKey]: { ...current, ...next } };
        }
        return turn;
      })
    );
  };

  const streamCompletion = async ({ turnId, slotKey, targetModel, messages }) => {
    const controller = new AbortController();
    controllersRef.current.push(controller);
    const startedAt = performance.now();
    let ttftMs = null;
    let contentText = "";
    let reasoningText = "";
    let chunkCount = 0;
    let promptTokens = 0;
    let completionTokens = 0;

    try {
      const headers = { "Content-Type": "application/json" };
      if (defaultApiKeyRef.current) {
        headers["Authorization"] = `Bearer ${defaultApiKeyRef.current}`;
      }

      const res = await fetch("/v1/chat/completions", {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: targetModel,
          messages,
          stream: true,
          stream_options: { include_usage: true },
          max_tokens: Math.max(16, Number(maxTokens) || 1024),
          temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.7,
        }),
      });

      const edgeHeader = res.headers.get("x-9r-edge") || null;

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        let msg = `HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(errText);
          msg = parsed?.error?.message || parsed?.error || msg;
        } catch {
          if (errText) msg = `${msg}: ${errText.slice(0, 220)}`;
        }
        updateSlot(turnId, slotKey, {
          running: false,
          status: res.status,
          totalMs: Math.round(performance.now() - startedAt),
          edge: edgeHeader,
          error: typeof msg === "string" ? msg : JSON.stringify(msg),
        });
        return;
      }

      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("text/event-stream")) {
        const data = await res.json().catch(() => ({}));
        const totalMs = Math.round(performance.now() - startedAt);
        const msgObj = data?.choices?.[0]?.message || {};
        const text =
          typeof msgObj.content === "string"
            ? msgObj.content
            : Array.isArray(msgObj.content)
              ? msgObj.content.map((p) => p?.text || "").join("")
              : JSON.stringify(data, null, 2);
        const reasoning = msgObj.reasoning_content || msgObj.reasoning || "";
        promptTokens = data?.usage?.prompt_tokens || 0;
        completionTokens = data?.usage?.completion_tokens || Math.max(1, Math.round(text.length / 4));
        const tokPerSec = totalMs > 0 ? Number(((completionTokens / totalMs) * 1000).toFixed(1)) : null;

        updateSlot(turnId, slotKey, {
          running: false,
          status: res.status,
          ttftMs: totalMs,
          totalMs,
          promptTokens,
          completionTokens,
          tokPerSec,
          edge: edgeHeader,
          content: text || "(empty response)",
          reasoning,
          error: "",
        });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload);
            const deltaObj = parsed?.choices?.[0]?.delta || {};
            const deltaContent = typeof deltaObj.content === "string" ? deltaObj.content : "";
            const deltaReasoning =
              typeof deltaObj.reasoning_content === "string"
                ? deltaObj.reasoning_content
                : typeof deltaObj.reasoning === "string"
                  ? deltaObj.reasoning
                  : "";

            if (deltaContent || deltaReasoning) {
              if (ttftMs === null) ttftMs = Math.round(performance.now() - startedAt);
              if (deltaContent) contentText += deltaContent;
              if (deltaReasoning) reasoningText += deltaReasoning;
              chunkCount += 1;
            }

            if (parsed?.usage) {
              promptTokens = parsed.usage.prompt_tokens || promptTokens;
              completionTokens = parsed.usage.completion_tokens || completionTokens;
            }

            const elapsed = Math.max(1, Math.round(performance.now() - startedAt));
            const combinedLen = contentText.length + reasoningText.length;
            const estOut = completionTokens || Math.max(chunkCount, Math.round(combinedLen / 4));
            const genSec = Math.max(0.05, (elapsed - (ttftMs || 0)) / 1000);

            updateSlot(turnId, slotKey, {
              running: true,
              status: res.status,
              ttftMs,
              totalMs: elapsed,
              promptTokens,
              completionTokens: estOut,
              tokPerSec: estOut > 0 ? Number((estOut / genSec).toFixed(1)) : null,
              edge: edgeHeader,
              content: contentText,
              reasoning: reasoningText,
              error: "",
            });
          } catch {
            // Ignore malformed SSE chunks
          }
        }
      }

      const totalMs = Math.round(performance.now() - startedAt);
      const combinedLen = contentText.length + reasoningText.length;
      const finalOut = completionTokens || Math.max(chunkCount, Math.round(combinedLen / 4));
      const genSec = Math.max(0.05, (totalMs - (ttftMs || 0)) / 1000);

      updateSlot(turnId, slotKey, {
        running: false,
        status: res.status,
        ttftMs: ttftMs ?? totalMs,
        totalMs,
        promptTokens,
        completionTokens: finalOut,
        tokPerSec: finalOut > 0 ? Number((finalOut / genSec).toFixed(1)) : null,
        edge: edgeHeader,
        content: contentText || (reasoningText ? "" : "(empty response)"),
        reasoning: reasoningText,
        error: "",
      });
    } catch (err) {
      if (err?.name === "AbortError") {
        updateSlot(turnId, slotKey, (prev) => ({
          ...prev,
          running: false,
          totalMs: prev.totalMs ?? Math.round(performance.now() - startedAt),
          error: prev.content || prev.reasoning ? "" : "Stopped",
        }));
      } else {
        updateSlot(turnId, slotKey, {
          running: false,
          status: 500,
          totalMs: Math.round(performance.now() - startedAt),
          error: err?.message || "Request failed",
        });
      }
    }
  };

  const sendMessage = async (overrideText) => {
    const text = (typeof overrideText === "string" ? overrideText : input).trim();
    if (!text || !modelA || isRunning) return;

    const priorTurns = turns;
    const userTurnId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const assistantTurnId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const useCompare = compareMode && Boolean(modelB);
    const userTurn = { id: userTurnId, role: "user", content: text };
    const assistantTurn = useCompare
      ? {
          id: assistantTurnId,
          role: "compare",
          a: createAssistantSlot(modelA),
          b: createAssistantSlot(modelB),
        }
      : {
          id: assistantTurnId,
          role: "assistant",
          ...createAssistantSlot(modelA),
        };

    setInput("");
    setTurns((prev) => [...prev, userTurn, assistantTurn]);
    controllersRef.current = [];

    if (useCompare) {
      const historyA = buildHistoryForSlot(priorTurns, "a", systemPrompt, text);
      const historyB = buildHistoryForSlot(priorTurns, "b", systemPrompt, text);
      await Promise.all([
        streamCompletion({ turnId: assistantTurnId, slotKey: "a", targetModel: modelA, messages: historyA }),
        streamCompletion({ turnId: assistantTurnId, slotKey: "b", targetModel: modelB, messages: historyB }),
      ]);
    } else {
      const history = buildHistoryForSlot(priorTurns, "a", systemPrompt, text);
      await streamCompletion({ turnId: assistantTurnId, slotKey: null, targetModel: modelA, messages: history });
    }
  };

  const handleStop = () => {
    for (const ctrl of controllersRef.current) ctrl.abort();
    controllersRef.current = [];
  };

  const handleNewChat = () => {
    handleStop();
    setTurns([]);
    setInput("");
    textareaRef.current?.focus();
  };

  const handleCopy = async (key, text) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleModalSelect = (selected) => {
    const value = typeof selected === "string" ? selected : selected?.value || selected?.id || selected?.name;
    if (!value) return;
    if (pickerTarget === "B") {
      setModelB(value);
    } else {
      setModelA(value);
    }
  };

  const getModelIcon = (modelId) => {
    if (modelId === "9r/auto") return "bolt";
    if (comboNameSet.has(modelId)) return "layers";
    return "smart_toy";
  };

  const renderAssistantBlock = (slot, copyId, labelPrefix = null) => {
    const isCopied = copiedKey === copyId;
    const hasMetrics =
      slot.ttftMs !== null ||
      slot.totalMs !== null ||
      slot.tokPerSec !== null ||
      slot.promptTokens > 0 ||
      slot.completionTokens > 0 ||
      Boolean(slot.edge);

    return (
      <div className="flex flex-col gap-2 min-w-0 rounded-2xl border border-border bg-surface/80 p-3.5 transition-colors">
        {/* Header: model badge + status + copy */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-brand-500/10 text-primary">
              <span className="material-symbols-outlined text-[15px]">{getModelIcon(slot.model)}</span>
            </div>
            {labelPrefix && (
              <span className="shrink-0 rounded bg-border/60 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                {labelPrefix}
              </span>
            )}
            <span className="truncate font-mono text-xs font-semibold text-text-main" title={slot.model}>
              {slot.model}
            </span>
            {slot.running && (
              <span className="inline-flex items-center gap-1 rounded-full bg-brand-500/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
                Streaming
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {slot.content && (
              <button
                type="button"
                onClick={() => handleCopy(copyId, slot.content)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-text-muted hover:bg-border/50 hover:text-text-main transition-colors cursor-pointer"
                title={isCopied ? "Copied" : "Copy response"}
                aria-label="Copy response"
              >
                <span className="material-symbols-outlined text-[15px]">
                  {isCopied ? "check" : "content_copy"}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Collapsible reasoning / thinking block */}
        {slot.reasoning && (
          <details className="group rounded-xl border border-border/70 bg-black/[0.03] dark:bg-white/[0.03] px-3 py-2">
            <summary className="flex cursor-pointer select-none items-center gap-1.5 text-[11px] font-medium text-text-muted hover:text-text-main list-none">
              <span className="material-symbols-outlined text-[14px] transition-transform group-open:rotate-90">
                chevron_right
              </span>
              <span>Thinking</span>
              <span className="ml-auto font-mono text-[10px] opacity-70">
                {slot.reasoning.length.toLocaleString()} chars
              </span>
            </summary>
            <div className="mt-2 max-h-60 overflow-y-auto border-t border-border/50 pt-2 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-text-muted">
              {slot.reasoning}
            </div>
          </details>
        )}

        {/* Response body or error */}
        {slot.error ? (
          <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-xs font-mono text-red-400 break-words">
            {slot.error}
          </div>
        ) : (
          <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-text-main">
            {slot.content ||
              (slot.running ? (
                <span className="text-xs text-text-muted">Waiting for first token...</span>
              ) : null)}
            {slot.running && slot.content && (
              <span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse rounded-xs bg-primary/80" />
            )}
          </div>
        )}

        {/* Metrics footer */}
        {hasMetrics && (
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border/60 pt-2 text-[11px] text-text-muted tabular-nums">
            {slot.ttftMs !== null && <span>TTFT {slot.ttftMs}ms</span>}
            {slot.totalMs !== null && (
              <>
                {slot.ttftMs !== null && <span className="opacity-40">·</span>}
                <span>Total {slot.totalMs}ms</span>
              </>
            )}
            {slot.tokPerSec !== null && (
              <>
                <span className="opacity-40">·</span>
                <span className="font-medium text-text-main">{slot.tokPerSec} tok/s</span>
              </>
            )}
            {(slot.promptTokens > 0 || slot.completionTokens > 0) && (
              <>
                <span className="opacity-40">·</span>
                <span>
                  {slot.promptTokens.toLocaleString()} / {slot.completionTokens.toLocaleString()} tok
                </span>
              </>
            )}
            {slot.edge && (
              <>
                <span className="opacity-40">·</span>
                <span className="inline-flex items-center gap-1 rounded-md border border-brand-500/30 bg-brand-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-primary">
                  <span className="material-symbols-outlined text-[11px]">bolt</span>
                  {slot.edge}
                </span>
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-[calc(100dvh-7.25rem)] min-h-[540px] flex-col rounded-2xl border border-border bg-surface/60 overflow-hidden">
      {/* Top Bar */}
      <header className="shrink-0 border-b border-border bg-surface/90 px-3.5 py-2.5 backdrop-blur-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left: Model A (+ optional Model B) selector pills */}
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setPickerTarget("A")}
              disabled={isRunning}
              className="group inline-flex max-w-[260px] sm:max-w-[320px] items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text-main hover:border-brand-500/50 hover:bg-brand-500/5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              title="Select Model A or Combo"
            >
              <span className="material-symbols-outlined text-[16px] text-primary shrink-0">
                {getModelIcon(modelA)}
              </span>
              {compareMode && (
                <span className="text-[10px] font-semibold uppercase text-text-muted shrink-0">A</span>
              )}
              <span className="truncate font-mono">{modelA || "Select model"}</span>
              <span className="material-symbols-outlined text-[16px] text-text-muted group-hover:text-text-main shrink-0">
                expand_more
              </span>
            </button>

            {compareMode && (
              <button
                type="button"
                onClick={() => setPickerTarget("B")}
                disabled={isRunning}
                className="group inline-flex max-w-[260px] sm:max-w-[320px] items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text-main hover:border-brand-500/50 hover:bg-brand-500/5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                title="Select Model B or Combo"
              >
                <span className="material-symbols-outlined text-[16px] text-primary shrink-0">
                  {getModelIcon(modelB)}
                </span>
                <span className="text-[10px] font-semibold uppercase text-text-muted shrink-0">B</span>
                <span className="truncate font-mono">{modelB || "Select model B"}</span>
                <span className="material-symbols-outlined text-[16px] text-text-muted group-hover:text-text-main shrink-0">
                  expand_more
                </span>
              </button>
            )}

            {modelA !== "9r/auto" && (
              <button
                type="button"
                onClick={() => setModelA("9r/auto")}
                disabled={isRunning}
                className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-surface px-2 py-1 text-[11px] font-mono text-text-muted hover:border-brand-500/40 hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
                title="Quick switch to 9r/auto"
              >
                <span className="material-symbols-outlined text-[13px]">bolt</span>
                <span>9r/auto</span>
              </button>
            )}

            {!loadingCatalog && (
              <span className="hidden md:inline-flex items-center gap-1 text-[11px] text-text-muted tabular-nums">
                <span>{combos.length} combos</span>
                <span className="opacity-40">·</span>
                <span>{models.length} models</span>
              </span>
            )}
          </div>

          {/* Right: Compare, Settings, New Chat */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setCompareMode((prev) => {
                  const next = !prev;
                  if (next && !modelB) {
                    const fallback = models.find((id) => id !== modelA) || modelA;
                    setModelB(fallback);
                  }
                  return next;
                });
              }}
              disabled={isRunning}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                compareMode
                  ? "border-brand-500/40 bg-brand-500/10 text-primary"
                  : "border-border bg-surface text-text-muted hover:text-text-main hover:border-brand-500/30"
              }`}
              title="Toggle side-by-side model comparison"
            >
              <span className="material-symbols-outlined text-[16px]">compare_arrows</span>
              <span className="hidden sm:inline">Compare</span>
            </button>

            <button
              type="button"
              onClick={() => setShowSettings((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                showSettings || systemPrompt.trim()
                  ? "border-brand-500/40 bg-brand-500/10 text-primary"
                  : "border-border bg-surface text-text-muted hover:text-text-main hover:border-brand-500/30"
              }`}
              title="Generation settings"
            >
              <span className="material-symbols-outlined text-[16px]">tune</span>
              <span className="hidden sm:inline">Settings</span>
            </button>

            <button
              type="button"
              onClick={handleNewChat}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text-muted hover:text-text-main hover:border-brand-500/30 transition-colors cursor-pointer"
              title="Start new chat"
            >
              <span className="material-symbols-outlined text-[16px]">
                {turns.length > 0 ? "delete_outline" : "add"}
              </span>
              <span className="hidden sm:inline">New Chat</span>
            </button>
          </div>
        </div>

        {/* Collapsible Settings Drawer */}
        {showSettings && (
          <div className="mt-2.5 grid grid-cols-1 gap-2.5 border-t border-border/70 pt-2.5 sm:grid-cols-12">
            <div className="sm:col-span-8 flex flex-col gap-1">
              <label className="text-[11px] font-medium text-text-muted">System Prompt</label>
              <input
                type="text"
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder="You are a concise, technically accurate assistant..."
                className="h-8 rounded-lg border border-border bg-bg/60 px-2.5 text-xs text-text-main placeholder-text-muted/60 focus:outline-none focus:ring-1 focus:ring-primary/50"
              />
            </div>
            <div className="sm:col-span-2 flex flex-col gap-1">
              <label className="text-[11px] font-medium text-text-muted">Max Tokens</label>
              <input
                type="number"
                min="16"
                max="32768"
                value={maxTokens}
                onChange={(e) => setMaxTokens(e.target.value)}
                className="h-8 rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs text-text-main focus:outline-none focus:ring-1 focus:ring-primary/50"
              />
            </div>
            <div className="sm:col-span-2 flex flex-col gap-1">
              <label className="text-[11px] font-medium text-text-muted">Temperature</label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="2"
                value={temperature}
                onChange={(e) => setTemperature(e.target.value)}
                className="h-8 rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs text-text-main focus:outline-none focus:ring-1 focus:ring-primary/50"
              />
            </div>
          </div>
        )}
      </header>

      {/* Conversation Area */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto px-4 py-5 custom-scrollbar"
      >
        {turns.length === 0 ? (
          <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center gap-6 py-8 text-center">
            <div className="flex flex-col items-center gap-2.5">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-brand-500/30 bg-brand-500/10 text-primary">
                <span className="material-symbols-outlined text-[24px]">smart_toy</span>
              </div>
              <h1 className="text-xl font-semibold tracking-tight text-text-main">
                Playground
              </h1>
              <p className="max-w-md text-xs leading-relaxed text-text-muted">
                Test any active provider model or combo with live streaming, reasoning output, and latency telemetry.
              </p>
            </div>

            {/* Quick model/combo shortcuts */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <button
                type="button"
                onClick={() => setModelA("9r/auto")}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer ${
                  modelA === "9r/auto"
                    ? "border-brand-500/40 bg-brand-500/10 text-primary"
                    : "border-border bg-surface text-text-muted hover:text-text-main hover:border-brand-500/40"
                }`}
              >
                <span className="material-symbols-outlined text-[13px]">bolt</span>
                <span>9r/auto</span>
              </button>
              {combos.slice(0, 5).map((combo) => (
                <button
                  key={combo.id || combo.name}
                  type="button"
                  onClick={() => setModelA(combo.name)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer ${
                    modelA === combo.name
                      ? "border-brand-500/40 bg-brand-500/10 text-primary"
                      : "border-border bg-surface text-text-muted hover:text-text-main hover:border-brand-500/40"
                  }`}
                >
                  <span className="material-symbols-outlined text-[13px]">layers</span>
                  <span>{combo.name}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => setPickerTarget("A")}
                className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2.5 py-1 text-[11px] text-text-muted hover:border-brand-500/40 hover:text-primary transition-colors cursor-pointer"
              >
                <span>Browse all...</span>
              </button>
            </div>

            {/* Starter prompt chips */}
            <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
              {STARTER_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => sendMessage(item.prompt)}
                  className="group flex flex-col items-start gap-1 rounded-xl border border-border bg-surface/80 p-3 text-left hover:border-brand-500/40 hover:bg-brand-500/5 transition-colors cursor-pointer"
                >
                  <span className="text-[11px] font-semibold text-text-main group-hover:text-primary transition-colors">
                    {item.label}
                  </span>
                  <span className="line-clamp-2 text-xs text-text-muted">
                    {item.prompt}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className={`mx-auto flex flex-col gap-4 ${compareMode ? "max-w-6xl" : "max-w-3xl"}`}>
            {turns.map((turn) => {
              if (turn.role === "user") {
                return (
                  <div key={turn.id} className="flex justify-end">
                    <div className="flex max-w-[85%] sm:max-w-[75%] items-start gap-2.5">
                      <div className="rounded-2xl rounded-tr-sm border border-brand-500/25 bg-brand-500/10 px-4 py-2.5 text-sm leading-relaxed text-text-main whitespace-pre-wrap break-words">
                        {turn.content}
                      </div>
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-text-muted">
                        <span className="material-symbols-outlined text-[16px]">person</span>
                      </div>
                    </div>
                  </div>
                );
              }

              if (turn.role === "compare") {
                return (
                  <div key={turn.id} className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {renderAssistantBlock(turn.a, `${turn.id}-a`, "A")}
                    {renderAssistantBlock(turn.b, `${turn.id}-b`, "B")}
                  </div>
                );
              }

              return (
                <div key={turn.id} className="w-full">
                  {renderAssistantBlock(turn, turn.id)}
                </div>
              );
            })}
            <div ref={bottomAnchorRef} />
          </div>
        )}
      </div>

      {/* Bottom Sticky Composer */}
      <div className="shrink-0 border-t border-border bg-surface/90 px-3.5 py-3 backdrop-blur-sm">
        <div className={`mx-auto ${compareMode ? "max-w-6xl" : "max-w-3xl"}`}>
          <div className="flex items-end gap-2 rounded-2xl border border-border bg-surface px-3 py-2 focus-within:border-brand-500/50 focus-within:ring-1 focus-within:ring-brand-500/25 transition-all">
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isRunning}
              placeholder={
                compareMode
                  ? `Message ${modelA} & ${modelB || "Model B"}...`
                  : `Message ${modelA}...`
              }
              className="max-h-[180px] flex-1 resize-none bg-transparent py-1 text-sm text-text-main placeholder-text-muted/70 focus:outline-none disabled:opacity-60"
            />
            {isRunning ? (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-red-500/15 text-red-400 hover:bg-red-500/25 transition-colors cursor-pointer"
                title="Stop generation"
                aria-label="Stop generation"
              >
                <span className="material-symbols-outlined text-[18px]">stop_circle</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => sendMessage()}
                disabled={!input.trim() || !modelA}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-500/15 text-primary hover:bg-brand-500/25 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                title="Send message (Enter)"
                aria-label="Send message"
              >
                <span className="material-symbols-outlined text-[18px]">send</span>
              </button>
            )}
          </div>
          <div className="mt-1.5 flex items-center justify-between px-1 text-[10px] text-text-muted">
            <span>Enter to send · Shift+Enter for new line</span>
            <span className="font-mono">
              temp {temperature} · max {maxTokens} tok
            </span>
          </div>
        </div>
      </div>

      {/* Full Searchable Model & Combo Picker Modal */}
      <ModelSelectModal
        isOpen={pickerTarget !== null}
        onClose={() => setPickerTarget(null)}
        onSelect={handleModalSelect}
        selectedModel={pickerTarget === "B" ? modelB : modelA}
        activeProviders={activeProviders}
        modelAliases={modelAliases}
        title={pickerTarget === "B" ? "Select Model B or Combo" : "Select Model or Combo"}
        size="lg"
        closeOnSelect={true}
      />
    </div>
  );
}
