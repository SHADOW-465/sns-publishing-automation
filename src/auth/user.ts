// Display name of the person signed in on the web. Desktop file:// never calls setSignedInUser.
let signedIn: string | null = null

export function setSignedInUser(name: string | null) {
  signedIn = name
}

/** Trimmed signed-in name, or '' when signed out or on the desktop app. */
export function signedInName(): string {
  return (signedIn ?? '').trim()
}
