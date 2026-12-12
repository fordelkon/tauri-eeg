/** IME boundary events may carry the legacy 229 signal before compositionstart
 * or after compositionend, when isComposing is still false. */
export type ImeKey = {
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode?: number;
};

export function isImeKey(event: ImeKey): boolean {
  return event.isComposing || event.key === 'Process' || event.keyCode === 229;
}
