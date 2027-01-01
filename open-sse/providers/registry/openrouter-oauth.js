export default {
  id: "openrouter-oauth",
  priority: 72,
  hasFree: true,
  alias: "oro",
  uiAlias: "oro",
  display: {
    name: "OpenRouter OAuth",
    icon: "router",
    color: "#F97316",
    textIcon: "ORO",
    website: "https://openrouter.ai",
    notice: {
      text: "OAuth PKCE login (daftar email bebas non-Gmail, tanpa kartu kredit). Free models di-sync otomatis setiap 24 jam.",
      signupUrl: "https://openrouter.ai",
    },
  },
  category: "oauth",
  transport: {
    baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    thinkingFormat: "openai",
    headers: {
      "HTTP-Referer": "https://endpoint-proxy.local",
      "X-Title": "Endpoint Proxy",
    },
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
    },
  },
  models: [
    { id: "openrouter/free", name: "OpenRouter Free Models Router" },
    { id: "deepseek/deepseek-r1-0528:free", name: "DeepSeek R1 0528 (Free)" },
    { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B Instruct (Free)" },
    { id: "qwen/qwen3-coder:free", name: "Qwen3 Coder (Free)" },
    { id: "google/gemma-3-27b-it:free", name: "Gemma 3 27B IT (Free)" },
    { id: "nvidia/nemotron-3-nano-30b-a3b:free", name: "NVIDIA Nemotron 3 Nano 30B (Free)" },
  ],
  modelsFetcher: { url: "https://openrouter.ai/api/v1/models", type: "openrouter-free" },
  passthroughModels: true,
  oauth: {
    authorizeUrl: "https://openrouter.ai/auth",
    tokenUrl: "https://openrouter.ai/api/v1/auth/keys",
    keyInfoUrl: "https://openrouter.ai/api/v1/auth/key",
    codeChallengeMethod: "S256",
  },
};
