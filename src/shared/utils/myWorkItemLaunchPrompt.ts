/**
 * Fence language the My Work item chat uses for a drafted coding-agent prompt.
 * The server instructions ask the model to wrap the prompt in this fence, and
 * the client reads it back out of the reply.
 */
export const MY_WORK_LAUNCH_PROMPT_FENCE = 'apex-launch-prompt';

const LAUNCH_PROMPT_BLOCK = /```apex-launch-prompt[ \t]*\r?\n([\s\S]*?)\r?\n?```/g;

/** Returns the body of the last `apex-launch-prompt` block in a reply, or null. */
export function extractMyWorkLaunchPrompt(text: string | null | undefined): string | null {
  if (!text) return null;
  let last: string | null = null;
  for (const match of text.matchAll(LAUNCH_PROMPT_BLOCK)) {
    const body = match[1]?.trim();
    if (body) last = body;
  }
  return last;
}
