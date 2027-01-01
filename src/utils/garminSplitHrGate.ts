/** Single release interlock for the settled response and both split surfaces.
 * No environment, URL, user setting or response can activate it. */
export function garminSplitHrEnabled(): boolean {
  return true;
}
