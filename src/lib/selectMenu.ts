// Shared by React and the canvas DOM adapter. Keep this module independent of the engine.
export function bindSelectMenu(trigger: HTMLButtonElement, menu: HTMLElement, close: () => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])'));
  let active = Math.max(0, items.findIndex(item => item.getAttribute('aria-selected') === 'true'));

  function position() {
    const rect = trigger.getBoundingClientRect();
    if (!trigger.isConnected || !rect.width || !rect.height || rect.bottom <= 0 || rect.top >= window.innerHeight) return close();
    const gap = 6;
    const margin = 10;
    const above = rect.top - gap - margin;
    const below = window.innerHeight - rect.bottom - gap - margin;
    menu.style.minWidth = Math.min(Math.max(rect.width, 184), window.innerWidth - 2 * margin) + 'px';
    const up = below < Math.min(menu.scrollHeight + 2, 280) && above > below;
    menu.style.maxHeight = Math.max(0, Math.min(280, up ? above : below)) + 'px';
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin)) + 'px';
    menu.style.top = (up ? rect.top - gap - height : rect.bottom + gap) + 'px';
  }

  function highlight(index: number) {
    items[active]?.classList.remove('is-active');
    active = index;
    const item = items[index];
    if (!item) return;
    item.classList.add('is-active');
    trigger.setAttribute('aria-activedescendant', item.id);
    item.scrollIntoView({ block: 'nearest' });
  }

  function outside(event: Event) {
    const target = event.target as Node;
    if (!trigger.contains(target) && !menu.contains(target)) close();
  }
  document.addEventListener('pointerdown', outside, { capture: true, signal });
  document.addEventListener('focusin', outside, { capture: true, signal });
  window.addEventListener('resize', position, { signal });
  window.addEventListener('scroll', event => {
    if (!menu.contains(event.target as Node)) position();
  }, { capture: true, signal });
  trigger.addEventListener('keydown', event => {
    if (event.key === 'Tab') return close();
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return close();
    if (event.key === 'Enter' || event.key === ' ') return items[active]?.click();
    if (event.key === 'Home') highlight(0);
    else if (event.key === 'End') highlight(items.length - 1);
    else highlight(Math.max(0, Math.min(items.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))));
  }, { signal });
  // A canvas redraw may replace the trigger while its menu is still in document.body.
  const observer = new ResizeObserver(position);
  observer.observe(trigger);
  position();
  highlight(active);
  return () => {
    controller.abort();
    observer.disconnect();
    trigger.removeAttribute('aria-activedescendant');
  };
}
