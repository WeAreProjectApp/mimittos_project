'use client'

const STORAGE_KEY = 'mimittos_sign_up_email'

/** Keep the email of a guest for the sign-up page, in this tab only. Page addresses carry the order, never the email. */
export function keepSignUpEmail(email: string) {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, email)
  } catch {
    // Without storage, whoever signs up types it again.
  }
}

/** Return the email kept for the sign-up page, once. */
export function takeSignUpEmail(): string {
  try {
    const email = window.sessionStorage.getItem(STORAGE_KEY) ?? ''
    window.sessionStorage.removeItem(STORAGE_KEY)
    return email
  } catch {
    return ''
  }
}
