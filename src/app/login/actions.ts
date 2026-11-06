"use server";

import { sendPasswordResetEmail } from "@/lib/password-reset";

export async function requestPasswordResetAction(email: string) {
  try {
    return await sendPasswordResetEmail(email);
  } catch {
    return { error: "We couldn't send the email just now — please try again in a minute." };
  }
}
