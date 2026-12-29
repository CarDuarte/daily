// Updates someone is still writing. They stay in this browser until they are added, so closing the
// task, or a phone dropping the page in the background, doesn't lose them. Signing out erases them.

const PREFIX = 'daily.draft.';

export function readDraft(key: string): string {
  try {
    return localStorage.getItem(PREFIX + key) ?? '';
  } catch {
    return '';
  }
}

export function keepDraft(key: string, text: string) {
  try {
    if (text.trim()) localStorage.setItem(PREFIX + key, text);
    else localStorage.removeItem(PREFIX + key);
  } catch {
    // Then it only stays as long as the task is open.
  }
}

export function eraseDrafts() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  } catch {
    // Then nothing was kept there either.
  }
}
