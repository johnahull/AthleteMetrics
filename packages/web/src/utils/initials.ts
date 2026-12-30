/** First letter of each name, case unchanged. */
export function initials(firstName: string, lastName: string): string {
  return firstName.charAt(0) + lastName.charAt(0);
}
