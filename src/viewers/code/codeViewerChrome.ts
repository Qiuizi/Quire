/** The compact "阅读 Aa" chrome bar is only for read mode; editing has its own toolbar. */
export function codeViewerBarVisible(editing: boolean): boolean {
  return !editing;
}
