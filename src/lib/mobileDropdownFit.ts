/**
 * Phones: every search dropdown shows at most 6 results, then scrolls,
 * and never runs behind the on-screen keyboard.
 *
 * Works app-wide without changing each search box: when a text box has focus and a
 * dropdown list is open for it, the list's height is capped to its first 6 rows and to
 * the space left above the keyboard. Lists marked with data-m6 (full-screen pickers)
 * get the same treatment. Computers (768 px and wider) are left alone.
 */

const MAX_ROWS = 6;
const PHONE_MAX_WIDTH = 768;
const FIT_ATTR = 'data-m6-fit';

const isPhone = () => window.innerWidth < PHONE_MAX_WIDTH;

function visible(el: Element): boolean {
  const r = (el as HTMLElement).getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none';
}

function isTextInput(el: Element | null): el is HTMLInputElement {
  if (!(el instanceof HTMLInputElement)) return false;
  const t = (el.type || 'text').toLowerCase();
  return t === 'text' || t === 'search' || t === '' || t === 'tel' || t === 'email';
}

const isFloating = (el: Element) => {
  const pos = getComputedStyle(el).position;
  return pos === 'absolute' || pos === 'fixed';
};
const following = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

function closeUnder(input: HTMLElement, el: HTMLElement): boolean {
  const a = input.getBoundingClientRect();
  const b = el.getBoundingClientRect();
  // a real list: under the box (not an icon inside it), at least half as wide as the box
  return b.left < a.right && b.right > a.left && b.top >= a.bottom - 6 && b.top - a.bottom < 80
    && b.width >= a.width * 0.5 && b.height >= 40;
}

/** The floating panel that opened just under this search box (same idea as dropdownKeys). */
function panelFor(input: HTMLInputElement): HTMLElement | null {
  let node: HTMLElement | null = input.parentElement;
  for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
    const candidates = Array.from(node.querySelectorAll<HTMLElement>('[class*="absolute"],[class*="fixed"],[style*="position"]'));
    for (const el of candidates) {
      if (el === input || el.contains(input)) continue;
      if (!following(input, el) || !isFloating(el) || !visible(el)) continue;
      if (!closeUnder(input, el)) continue;
      return el;
    }
  }
  return null;
}

/** The part of the panel that scrolls (the panel itself, or the list inside it). */
function scrollerIn(panel: HTMLElement): HTMLElement {
  const own = getComputedStyle(panel).overflowY;
  if (own === 'auto' || own === 'scroll') return panel;
  const inner = Array.from(panel.querySelectorAll<HTMLElement>('*')).find(el => {
    const o = getComputedStyle(el).overflowY;
    return (o === 'auto' || o === 'scroll') && visible(el);
  });
  return inner || panel;
}

/** Result rows: the visible children of the list (or of its single wrapper). */
function rowsOf(list: HTMLElement): HTMLElement[] {
  let kids = Array.from(list.children).filter(visible) as HTMLElement[];
  if (kids.length === 1 && kids[0].children.length > 1) kids = Array.from(kids[0].children).filter(visible) as HTMLElement[];
  return kids;
}

function keyboardTop(): number {
  const vv = window.visualViewport;
  return vv ? vv.offsetTop + vv.height : window.innerHeight;
}

function fit(list: HTMLElement, input: HTMLElement | null, panel?: HTMLElement) {
  const rows = rowsOf(list);
  if (rows.length === 0) return;
  const top = list.getBoundingClientRect().top;
  const pad = parseFloat(getComputedStyle(list).paddingBottom) || 0;
  // height of the first 6 rows (measured as laid out, independent of the current scroll)
  const last = rows[Math.min(MAX_ROWS, rows.length) - 1];
  const sixRows = last.getBoundingClientRect().bottom - top + list.scrollTop + Math.min(pad, 2);
  // anything under the list inside the same panel (a footer bar) also has to stay above the keyboard
  const below = panel && panel !== list ? Math.max(0, panel.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom) : 0;
  const room = keyboardTop() - top - below - 8;

  // The box sits so low that even a few rows would be under the keyboard: move it up first.
  if (input && room < sixRows && input.getBoundingClientRect().top > 70 && !input.hasAttribute('data-m6-lifted')) {
    input.setAttribute('data-m6-lifted', '1');
    input.scrollIntoView({ block: 'start', behavior: 'smooth' });
    window.setTimeout(schedule, 350);
  }

  const max = Math.max(120, Math.min(sixRows, room));
  const want = `${Math.round(max)}px`;
  if (list.style.maxHeight !== want) {
    list.style.maxHeight = want;
    list.style.overflowY = 'auto';
    list.setAttribute(FIT_ATTR, '1');
  }
}

let raf = 0;
function schedule() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(apply);
}

function apply() {
  if (!isPhone()) return;
  const active = document.activeElement;
  const input = isTextInput(active) ? active : null;
  // Explicit lists (full-screen pickers) are always fitted while open
  document.querySelectorAll<HTMLElement>('[data-m6]').forEach(el => { if (visible(el)) fit(el, null); });
  if (!input) return;
  const panel = panelFor(input);
  if (panel) fit(scrollerIn(panel), input, panel);
}

export function installMobileDropdownFit(): () => void {
  if (typeof window === 'undefined') return () => {};
  const onFocusOut = (e: FocusEvent) => { (e.target as Element | null)?.removeAttribute?.('data-m6-lifted'); };
  const observer = new MutationObserver(() => {
    if (isPhone() && (isTextInput(document.activeElement) || document.querySelector('[data-m6]'))) schedule();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('focusin', schedule, true);
  window.addEventListener('input', schedule, true);
  window.addEventListener('focusout', onFocusOut, true);
  window.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('scroll', schedule);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(raf);
    window.removeEventListener('focusin', schedule, true);
    window.removeEventListener('input', schedule, true);
    window.removeEventListener('focusout', onFocusOut, true);
    window.removeEventListener('resize', schedule);
    window.visualViewport?.removeEventListener('resize', schedule);
    window.visualViewport?.removeEventListener('scroll', schedule);
  };
}
