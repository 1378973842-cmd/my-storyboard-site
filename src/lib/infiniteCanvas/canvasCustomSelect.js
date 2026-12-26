import { bindSelectMenu } from '../selectMenu.ts';

let openInstance = null;
let nextMenuId = 0;

export function closeAllCanvasCustomSelects() {
    openInstance?.close();
}

function skipSelect(el) {
    return el.matches('[hidden], [aria-hidden="true"], [data-no-custom-select], .is-hidden, .gen-dock-hidden-select, [multiple]')
        || el.size > 1 || el.style.display === 'none' || el.style.visibility === 'hidden';
}

export function mountCanvasCustomSelect(selectEl) {
    if(selectEl?.tagName !== 'SELECT' || !selectEl.parentNode) return null;
    if(selectEl.__canvasCustomSelect) return selectEl.__canvasCustomSelect;
    if(skipSelect(selectEl)) return null;

    // Keep business selectors on the native element so querySelector, value and change still work.
    const host = document.createElement('div');
    host.className = 'canvas-custom-select';
    const initialTabIndex = selectEl.getAttribute('tabindex');
    selectEl.before(host);
    host.appendChild(selectEl);
    selectEl.classList.add('canvas-custom-select-native');
    selectEl.tabIndex = -1;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'canvas-custom-select-trigger select-lite dg-select-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const label = document.createElement('span');
    label.className = 'canvas-custom-select-label';
    trigger.appendChild(label);
    host.appendChild(trigger);

    const menu = document.createElement('div');
    menu.id = 'canvas-select-' + (++nextMenuId);
    menu.className = 'dg-select-menu canvas-custom-select-menu canvas-custom-select-menu-portal';
    menu.setAttribute('role', 'listbox');
    menu.onmousedown = e => { e.preventDefault(); e.stopPropagation(); };
    menu.onpointerdown = e => e.stopPropagation();
    let unbind;
    // A synchronous innerHTML redraw can remove the trigger before its first resize notification.
    const detachObserver = new MutationObserver(() => {
        if(!trigger.isConnected) close();
    });

    function close() {
        if(openInstance !== api) return;
        openInstance = null;
        detachObserver.disconnect();
        unbind?.();
        unbind = null;
        host.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-controls');
        menu.remove();
        menu.replaceChildren();
    }

    function refresh() {
        host.style.cssText = selectEl.style.cssText;
        host.hidden = skipSelect(selectEl);
        trigger.disabled = selectEl.disabled;
        host.classList.toggle('is-disabled', trigger.disabled);
        label.textContent = selectEl.selectedOptions[0]?.label || '';
        trigger.title = selectEl.title || label.textContent;
        const name = selectEl.getAttribute('aria-label') || selectEl.title || selectEl.dataset.field || label.textContent;
        trigger.setAttribute('aria-label', name);
        menu.setAttribute('aria-label', name);
        if(openInstance === api) {
            close();
            if(!host.hidden && !trigger.disabled && host.isConnected) open();
        }
    }

    function open() {
        if(trigger.disabled || host.hidden) return;
        closeAllCanvasCustomSelects();
        refresh();
        Array.from(selectEl.options).forEach((opt, index) => {
            if(opt.hidden || opt.closest('optgroup[hidden]')) return;
            const item = document.createElement('div');
            item.id = menu.id + '-' + index;
            item.className = 'dg-select-option canvas-custom-select-option';
            item.setAttribute('role', 'option');
            item.setAttribute('aria-disabled', String(opt.matches(':disabled')));
            item.setAttribute('aria-selected', String(opt.selected));
            const text = document.createElement('span');
            text.textContent = opt.label;
            item.appendChild(text);
            item.onclick = e => {
                e.stopPropagation();
                if(opt.matches(':disabled') || selectEl.disabled) return;
                close();
                if(opt.selected) return;
                selectEl.selectedIndex = index;
                selectEl.dispatchEvent(new Event('input', { bubbles: true }));
                selectEl.dispatchEvent(new Event('change', { bubbles: true }));
                refresh();
            };
            menu.appendChild(item);
        });
        openInstance = api;
        host.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        trigger.setAttribute('aria-controls', menu.id);
        document.body.appendChild(menu);
        for(let parent = host; parent; parent = parent.parentElement){
            detachObserver.observe(parent, { childList: true });
        }
        // Initial positioning can synchronously close a hidden or detached trigger.
        const release = bindSelectMenu(trigger, menu, close);
        if(openInstance === api) unbind = release;
        else release();
    }

    trigger.onmousedown = e => e.stopPropagation();
    trigger.onfocus = () => selectEl.dispatchEvent(new FocusEvent('focus'));
    trigger.onclick = e => {
        e.stopPropagation();
        if(openInstance === api) close();
        else open();
    };
    trigger.onkeydown = e => {
        e.stopPropagation();
        if(openInstance !== api && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
            e.preventDefault();
            open();
        }
    };

    const observer = new MutationObserver(refresh);
    observer.observe(selectEl, {
        childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['disabled', 'hidden', 'aria-hidden', 'class', 'style', 'selected', 'label', 'data-no-custom-select'],
    });
    selectEl.addEventListener('change', refresh);
    const api = {
        close,
        refresh,
        destroy(){
            observer.disconnect();
            selectEl.removeEventListener('change', refresh);
            close();
            selectEl.classList.remove('canvas-custom-select-native');
            if(initialTabIndex === null) selectEl.removeAttribute('tabindex');
            else selectEl.setAttribute('tabindex', initialTabIndex);
            delete selectEl.__canvasCustomSelect;
            host.replaceWith(selectEl);
        },
    };
    selectEl.__canvasCustomSelect = api;
    refresh();
    return api;
}

export function mountCanvasCustomSelects(root, selector = 'select') {
    root?.querySelectorAll(selector).forEach(mountCanvasCustomSelect);
}
