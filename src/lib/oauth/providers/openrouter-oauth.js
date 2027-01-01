import { OPENROUTER_OAUTH_CONFIG } from "../constants/oauth.js";

const openrouterOAuth = {
  config: OPENROUTER_OAUTH_CONFIG,
  flowType: "authorization_code_pkce",
  buildAuthUrl: (config, redirectUri, state, codeChallenge) => {
    const callbackUrl = state
      ? `${redirectUri}${redirectUri.includes("?") ? "&" : "?"}state=${encodeURIComponent(state)}`
      : redirectUri;
    const params = new URLSearchParams({
      callback_url: callbackUrl,
      code_challenge: codeChallenge,
      code_challenge_method: config.codeChallengeMethod || "S256",
    });
    return `${config.authorizeUrl}?${params.toString()}`;
  },
  exchangeToken: async (config, code, _redirectUri, codeVerifier) => {
    const response = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        code,
        code_verifier: codeVerifier,
        code_challenge_method: config.codeChallengeMethod || "S256",
      }),
    });

    if (!response.ok) {
      const error = await response.text().catch(() => "");
      throw new Error(`OpenRouter OAuth token exchange failed (${response.status}): ${error}`);
    }

    const data = await response.json();
    if (!data?.key) {
      throw new Error("OpenRouter OAuth exchange did not return a key");
    }
    return data;
  },
  postExchange: async (tokens) => {
    if (!tokens?.key) return null;
    try {
      const res = await fetch(OPENROUTER_OAUTH_CONFIG.keyInfoUrl || "https://openrouter.ai/api/v1/auth/key", {
        method: "GET",
        headers: {
          Authorization: `Bearer ${tokens.key}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const json = await res.json();
      return json?.data || json || null;
    } catch {
      return null;
    }
  },
  mapTokens: (tokens, extra) => {
    const label = extra?.label || tokens?.user_id || null;
    return {
      accessToken: tokens.key,
      refreshToken: null,
      expiresIn: null,
      email: label,
      displayName: label ? `OpenRouter (${label})` : "OpenRouter OAuth",
      providerSpecificData: {
        authMethod: "oauth_pkce",
        openrouterUserId: tokens?.user_id || null,
        isFreeTier: extra?.is_free_tier ?? true,
        limit: extra?.limit ?? null,
      },
    };
  },
};

export default openrouterOAuth;
