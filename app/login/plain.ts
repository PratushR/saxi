/** Supabase's reasons, in plain words. */
export function plain(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("signup") || m.includes("sign up") || m.includes("not allowed"))
    return "New accounts are closed here for now.";
  if (m.includes("captcha")) return "The bot check didn't go through. Wait a moment and try again.";
  if (m.includes("expired") || m.includes("invalid")) return "That code didn't work. Check it, or ask for a new one.";
  if (m.includes("security purposes") || m.includes("rate limit")) return "A code was just sent. Wait a minute before asking for another.";
  if (m.includes("access_denied") || m.includes("cancel")) return "The sign-in was closed before it finished. Try again.";
  return "That didn't go through. Try again in a moment.";
}
