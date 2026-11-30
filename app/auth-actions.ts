"use server";
// Server actions for Settings -> Security and AI access. Every one re-checks the owner session.
// (Signing out is a plain form post to /auth/logout: the session cookie is __Host- prefixed and only the Worker sets it.)
import { revalidatePath } from "next/cache";
import { revokeGrant } from "@/lib/auth/grants";
import { removePasskey } from "@/lib/auth/store";
import { authEnv, getOwner } from "@/lib/owner";

type Result = { error?: string } | void;

async function owner() {
  const o = await getOwner();
  if (!o) throw new Error("Not signed in");
}

export async function removePasskeyAction(credentialId: string): Promise<Result> {
  await owner();
  const ok = await removePasskey(authEnv().DB, credentialId);
  if (!ok) return { error: "You can't remove your only passkey. Add another one first." };
  revalidatePath("/settings");
}

export async function revokeGrantAction(grantId: string): Promise<Result> {
  await owner();
  try {
    await revokeGrant(authEnv(), grantId);
  } catch (e) {
    return { error: (e as Error).message };
  }
  revalidatePath("/settings");
}
