/** Shared setup step titles used by the in-app setup checklist and the static site generator. */
export const SETUP_STEP_TITLES = {
  env: "Secret (OWNER_PASSPHRASE)",
  db: "Database (D1) and migrations",
  enc: "Encryption key",
  signin: "Sign in as the owner",
  source: "Choose a data source",
  connect: "Connect your first account",
  ai: "Connect your AI assistant",
} as const;

export type SetupStepKey = keyof typeof SETUP_STEP_TITLES;
