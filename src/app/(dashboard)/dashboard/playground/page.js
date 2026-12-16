"use client";

import { useState, useEffect, useRef } from "react";
import { Card, Button, Input, Badge, Toggle } from "@/shared/components";

const EMPTY_RESULT = {
  running: false,
  status: null,
  ttfbMs: null,
  totalMs: null,
  promptTokens: 0,
  completionTokens: 0,
  tokPerSec: null,
  text: "",
  error: "",
};

export default function PlaygroundPage() {
  const [models, setModels] = useState([]);
  const [loadingModels, setLoadingModels] = useState(true);
  const [modelA, setModelA] = useState("9r/auto");
  const [compareMode, setCompareMode] = useState(false);
  const [modelB, setModelB] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [prompt, setPrompt] = useState("Jelaskan dalam 3 kalimat singkat kenapa latency proxy penting untuk AI gateway.");
  const [maxTokens, setMaxTokens] = useState("512");
  const [temperature, setTemperature] = useState("0.7");

  const [resA, setResA] = useState(EMPTY_RESULT);
  const [resB, setResB] = useState(EMPTY_RESULT);
  const controllersRef = useRef([]);
  const defaultApiKeyRef = useRef(null);

  useEffect(() => {
    // Fetch default API key for playground auth (silent, background)
    fetch("/api/keys/default", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.key) defaultApiKeyRef.current = data.key;
      })
      .catch(() => {});

    fetch("/v1/models", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((data) => {
        const list = Array.isArray(data.data) ? data.data.map((m) => m.id).filter(Boolean) : [];
        setModels(list);
        if (list.length > 0 && !list.includes("9r/auto")) {
          setModelA(list[0]);
        }
        if (list.length > 1) {
          setModelB(list.find((id) => id !== "9r/auto") || list[1] || list[0]);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingModels(false));

    return () => {
      for (const ctrl of controllersRef.current) ctrl.abort();
    };
  }, []);

  const streamModel = async (targetModel, setter) => {
    const controller = new AbortController();
    controllersRef.current.push(controller);
    const startedAt = performance.now();
    let ttfbMs = null;
    let outputText = "";
    let chunkCount = 0;
    let promptTokens = 0;
    let completionTokens = 0;

    setter({ ...EMPTY_RESULT, running: true });

    try {
      const messages = [];
      if (systemPrompt.trim()) messages.push({ role: "system", content: systemPrompt.trim() });
      messages.push({ role: "user", content: prompt.trim() });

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
          max_tokens: Math.max(16, Number(maxTokens) || 512),
          temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.7,
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        let msg = `HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(errText);
          msg = parsed?.error?.message || parsed?.error || msg;
        } catch {
          if (errText) msg = `${msg}: ${errText.slice(0, 180)}`;
        }
        setter({
          ...EMPTY_RESULT,
          running: false,
          status: res.status,
          totalMs: Math.round(performance.now() - startedAt),
          error: msg,
        });
        return;
      }

      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("text/event-stream")) {
        const data = await res.json().catch(() => ({}));
        const totalMs = Math.round(performance.now() - startedAt);
        const text = data?.choices?.[0]?.message?.content || JSON.stringify(data, null, 2);
        promptTokens = data?.usage?.prompt_tokens || 0;
        completionTokens = data?.usage?.completion_tokens || Math.max(1, Math.round(text.length / 4));
        const tokPerSec = totalMs > 0 ? Number(((completionTokens / totalMs) * 1000).toFixed(1)) : null;
        setter({
          running: false,
          status: res.status,
          ttfbMs: totalMs,
          totalMs,
          promptTokens,
          completionTokens,
          tokPerSec,
          text,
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
            const delta = parsed?.choices?.[0]?.delta?.content || parsed?.choices?.[0]?.delta?.reasoning_content || "";
            if (delta) {
              if (ttfbMs === null) ttfbMs = Math.round(performance.now() - startedAt);
              outputText += delta;
              chunkCount += 1;
            }
            if (parsed?.usage) {
              promptTokens = parsed.usage.prompt_tokens || promptTokens;
              completionTokens = parsed.usage.completion_tokens || completionTokens;
            }
            const elapsed = Math.max(1, Math.round(performance.now() - startedAt));
            const estOut = completionTokens || Math.max(chunkCount, Math.round(outputText.length / 4));
            const genSec = Math.max(0.05, (elapsed - (ttfbMs || 0)) / 1000);
            setter({
              running: true,
              status: res.status,
              ttfbMs,
              totalMs: elapsed,
              promptTokens,
              completionTokens: estOut,
              tokPerSec: estOut > 0 ? Number((estOut / genSec).toFixed(1)) : null,
              text: outputText,
              error: "",
            });
          } catch {}
        }
      }

      const totalMs = Math.round(performance.now() - startedAt);
      const finalOut = completionTokens || Math.max(chunkCount, Math.round(outputText.length / 4));
      const genSec = Math.max(0.05, (totalMs - (ttfbMs || 0)) / 1000);
      setter({
        running: false,
        status: res.status,
        ttfbMs: ttfbMs ?? totalMs,
        totalMs,
        promptTokens,
        completionTokens: finalOut,
        tokPerSec: finalOut > 0 ? Number((finalOut / genSec).toFixed(1)) : null,
        text: outputText || "(empty response)",
        error: "",
      });
    } catch (err) {
      if (err?.name === "AbortError") {
        setter((prev) => ({ ...prev, running: false, error: prev.text ? "" : "Stopped" }));
      } else {
        setter({
          ...EMPTY_RESULT,
          running: false,
          status: 500,
          totalMs: Math.round(performance.now() - startedAt),
          error: err?.message || "Request failed",
        });
      }
    }
  };

  const isRunning = resA.running || resB.running;

  const handleRun = async (e) => {
    e.preventDefault();
    if (!prompt.trim() || !modelA || isRunning) return;
    controllersRef.current = [];
    const tasks = [streamModel(modelA, setResA)];
    if (compareMode && modelB) {
      tasks.push(streamModel(modelB, setResB));
    } else {
      setResB(EMPTY_RESULT);
    }
    await Promise.all(tasks);
  };

  const handleStop = () => {
    for (const ctrl of controllersRef.current) ctrl.abort();
    controllersRef.current = [];
  };

  const renderResultCard = (title, modelName, res) => (
    <Card className="flex flex-col gap-3 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/5 pb-2 dark:border-white/10">
        <div className="min-w-0">
          <span className="text-xs font-semibold uppercase text-text-muted">{title}</span>
          <p className="truncate font-mono text-sm font-semibold text-text-main">{modelName || "-"}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
          {res.running && <Badge variant="info">Streaming...</Badge>}
          {!res.running && res.status && (
            <Badge variant={res.status >= 200 && res.status < 300 ? "success" : "error"}>
              HTTP {res.status}
            </Badge>
          )}
          {res.ttfbMs !== null && <Badge variant="default">TTFB: {res.ttfbMs}ms</Badge>}
          {res.totalMs !== null && <Badge variant="default">Total: {res.totalMs}ms</Badge>}
          {res.tokPerSec !== null && <Badge variant="success">{res.tokPerSec} tok/s</Badge>}
        </div>
      </div>

      {res.error ? (
        <p className="rounded-lg bg-red-500/10 p-3 text-xs font-mono text-red-500 break-words">
          {res.error}
        </p>
      ) : (
        <pre className="min-h-[160px] max-h-[420px] overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-black/[0.02] p-3 text-xs leading-relaxed text-text-main dark:bg-white/[0.03]">
          {res.text || (res.running ? "Waiting for first token..." : "Run a prompt to see live output & latency metrics.")}
        </pre>
      )}

      {(res.promptTokens > 0 || res.completionTokens > 0) && (
        <div className="flex items-center gap-4 text-[11px] text-text-muted tabular-nums">
          <span>In: {res.promptTokens.toLocaleString()} tok</span>
          <span>Out: {res.completionTokens.toLocaleString()} tok</span>
        </div>
      )}
    </Card>
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Playground &amp; Benchmark</h1>
          <p className="text-sm text-text-muted">
            Live streaming chat test &amp; side-by-side latency/speed benchmark across all active models.
          </p>
        </div>
        <Toggle
          size="sm"
          checked={compareMode}
          label="Compare 2 Models"
          onChange={setCompareMode}
        />
      </div>

      <Card>
        <form onSubmit={handleRun} className="flex flex-col gap-4">
          <div className={`grid grid-cols-1 gap-3 ${compareMode ? "sm:grid-cols-2" : ""}`}>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-text-main">Model A</label>
              <select
                value={modelA}
                onChange={(e) => setModelA(e.target.value)}
                disabled={loadingModels || isRunning}
                className="h-10 rounded-xl border border-border bg-background px-3 text-sm font-mono text-text-main"
              >
                {models.length === 0 ? (
                  <option value="9r/auto">9r/auto</option>
                ) : (
                  models.map((id) => (
                    <option key={id} value={id}>{id}</option>
                  ))
                )}
              </select>
            </div>
            {compareMode && (
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-text-main">Model B (Compare)</label>
                <select
                  value={modelB}
                  onChange={(e) => setModelB(e.target.value)}
                  disabled={loadingModels || isRunning}
                  className="h-10 rounded-xl border border-border bg-background px-3 text-sm font-mono text-text-main"
                >
                  {models.map((id) => (
                    <option key={id} value={id}>{id}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Input
              label="System Prompt (optional)"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="You are a concise assistant..."
            />
            <Input
              label="Max Tokens"
              type="number"
              min="16"
              max="8192"
              value={maxTokens}
              onChange={(e) => setMaxTokens(e.target.value)}
            />
            <Input
              label="Temperature"
              type="number"
              step="0.1"
              min="0"
              max="2"
              value={temperature}
              onChange={(e) => setTemperature(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-text-main">Prompt</label>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Write a test prompt..."
              className="w-full resize-y rounded-[14px] lg-inset px-3.5 py-2.5 text-sm text-text-main placeholder-text-muted/70 focus:outline-none focus:ring-2 focus:ring-brand-500/25"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" icon="play_arrow" loading={isRunning} disabled={isRunning || !prompt.trim()}>
              {compareMode ? "Run Side-by-Side Benchmark" : "Run Test"}
            </Button>
            {isRunning && (
              <Button type="button" variant="danger" icon="stop" onClick={handleStop}>
                Stop
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              disabled={isRunning}
              onClick={() => {
                setResA(EMPTY_RESULT);
                setResB(EMPTY_RESULT);
              }}
            >
              Clear
            </Button>
          </div>
        </form>
      </Card>

      <div className={`grid grid-cols-1 gap-4 ${compareMode ? "lg:grid-cols-2" : ""}`}>
        {renderResultCard("Model A", modelA, resA)}
        {compareMode && renderResultCard("Model B", modelB, resB)}
      </div>
    </div>
  );
}
