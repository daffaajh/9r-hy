import { AI_PROVIDERS } from "@/shared/constants/providers";

export function usesAwsCredentialForm(provider) {
  return AI_PROVIDERS[provider]?.credentialForm === "aws";
}

const SENSITIVE_SPECIFIC_KEYS = new Set([
  "sessionToken",
  "opendesignControlKey",
  "dpopJwk",
  "zcodeJwtToken",
  "zaiBusinessToken",
  "zaiRefreshToken",
  "copilotToken",
  "clientSecret",
  "secretAccessKey",
  "awsSecretAccessKey",
  "privateKey",
  "cookie",
  "cookies",
  "password",
  "apiKey",
  "accessToken",
  "refreshToken",
  "idToken",
]);

export function toProviderConnectionResponse(connection) {
  const { apiKey, accessToken, refreshToken, idToken, ...safe } = connection;

  if (!connection.providerSpecificData || typeof connection.providerSpecificData !== "object") {
    return safe;
  }

  // Strip every credential/secret inside providerSpecificData so secrets never reach the client.
  const sanitizedSpecific = {};
  for (const [k, v] of Object.entries(connection.providerSpecificData)) {
    if (SENSITIVE_SPECIFIC_KEYS.has(k)) continue;
    sanitizedSpecific[k] = v;
  }

  return { ...safe, providerSpecificData: sanitizedSpecific };
}
