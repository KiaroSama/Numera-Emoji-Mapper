// Filters project the catalog onto the grid. Saves and history keep using ITEMS.
'use strict';

const filterSearch = requireEl<HTMLInputElement>('filterSearch');
const filterPanel = requireEl('filters');
const filterCount = requireEl('filterCount');
const filterEmpty = requireEl('filterEmpty');
const filterReorder = requireEl('filterReorder');
const filterReset = requireEl<HTMLButtonElement>('filterReset');
const filterChips = filterPanel.querySelectorAll<HTMLButtonElement>('button[data-filter]');
const FILTER: FilterState = { query: '', format: 'all', status: 'all' };
const filterFormats: Record<MediaFormat, string> = {
    static: 'webp',
    animated: 'tgs',
    video: 'webm',
};
const catalogCount = ITEMS.reduce((count, item) => count + Number(!item.isLogo), 0);
const searchHaystacks = new WeakMap<PanelItem, string>();
function searchTextOf(item: PanelItem): string {
    let hay = searchHaystacks.get(item);
    if (hay === undefined) {
        hay = [
            item.key,
            item.copyId,
            item.label,
            item.emoji,
            ...(item.sourceSets ?? []),
            item.pack != null ? `Pack ${item.pack}` : '',
        ]
            .filter(Boolean)
            .join('\n')
            .toLowerCase();
        searchHaystacks.set(item, hay);
    }
    return hay;
}

function isFilterField(value: string | undefined): value is FilterField {
    return value === 'format' || value === 'status';
}

function filtersActive(): boolean {
    return !!FILTER.query || FILTER.format !== 'all' || FILTER.status !== 'all';
}

function matchesFilters(item: PanelItem): boolean {
    if (item.isLogo || (FILTER.format !== 'all' && FILTER.format !== filterFormats[item.fmt]))
        return false;
    // The panel uses Holding to display every excluded catalog item.
    if (FILTER.status !== 'all' && item.included !== (FILTER.status === 'included')) return false;
    return !FILTER.query || searchTextOf(item).includes(FILTER.query);
}

function updateFilterCount(visible: number): void {
    const text = `Showing ${visible} of ${catalogCount}`;
    if (filterCount.textContent !== text) filterCount.textContent = text;
    filterEmpty.hidden = !filtersActive() || visible !== 0;
}

function applyFilters(): void {
    if (dragKey !== null) endDrag(false);
    for (const chip of filterChips) {
        const field = chip.dataset.filter;
        if (isFilterField(field))
            chip.setAttribute('aria-pressed', String(FILTER[field] === chip.value));
    }
    filterReorder.hidden = !filtersActive();
    filterReset.disabled = !filtersActive();
    relayout();
}

function resetFilters(): void {
    filterSearch.value = FILTER.query = '';
    FILTER.format = FILTER.status = 'all';
    if (document.activeElement === filterReset) filterSearch.focus();
    applyFilters();
}

filterSearch.addEventListener('input', () => {
    FILTER.query = filterSearch.value.trim().toLowerCase();
    applyFilters();
});
filterReset.addEventListener('click', resetFilters);
for (const chip of filterChips) {
    chip.addEventListener('click', () => {
        const field = chip.dataset.filter;
        if (isFilterField(field)) {
            FILTER[field] = chip.value;
            applyFilters();
        }
    });
}

function focusGridItem(index: number): void {
    const row = rowOfItem[index];
    if (row === undefined) return;
    if (!cards.has(ITEMS[index].key)) {
        scrollTo(0, gridTop + rows[row].top - headerH);
        render();
    }
    cards.get(ITEMS[index].key)?.focus();
}

grid.addEventListener('keydown', (event: KeyboardEvent) => {
    const card = event.target;
    if (
        !(card instanceof HTMLElement) ||
        !card.matches('.card:not(.logo)') ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing
    )
        return;
    const key = card.dataset.key;
    if (!key) return;
    const index = indexOfKey(key);
    if (index < 0) return;
    if (event.key === ' ' || event.key === 'Enter' || event.key.toLowerCase() === 'h') {
        event.preventDefault();
        if (event.repeat) return;
        // Keep keyboard focus in the grid if curation removes the active card.
        const fallback =
            card.nextElementSibling?.closest('.card:not(.logo)') ||
            card.previousElementSibling?.closest('.card:not(.logo)');
        if (event.key.toLowerCase() === 'h') {
            if (ITEMS[index].included) holdKeys(new Set([key]));
            else unholdKeys([key]);
        } else toggleGridCard(key, event.shiftKey);
        if (!card.isConnected) {
            if (fallback instanceof HTMLElement && fallback.isConnected) fallback.focus();
            else filterSearch.focus();
        }
        return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const row = rowOfItem[index];
    const currentRow = row === undefined ? undefined : rows[row];
    if (row === undefined || !currentRow || currentRow.sep) return;
    const indices = currentRow.indices;
    const column = indices.indexOf(index);
    const step = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
    const horizontal = ['ArrowLeft', 'ArrowRight'].includes(event.key);
    let target: number | undefined;
    if (horizontal) {
        for (let c = column + step; c >= 0 && c < indices.length; c += step) {
            if (!ITEMS[indices[c]].isLogo) {
                target = indices[c];
                break;
            }
        }
    }
    for (let r = row + step; target === undefined && r >= 0 && r < rows.length; r += step) {
        const candidateRow = rows[r];
        if (candidateRow.sep) continue;
        const next = candidateRow.indices.filter(i => !ITEMS[i].isLogo);
        if (next.length)
            target =
                next[
                    horizontal
                        ? step < 0
                            ? next.length - 1
                            : 0
                        : Math.min(column, next.length - 1)
                ];
    }
    event.preventDefault();
    if (target !== undefined && !ITEMS[target].isLogo) focusGridItem(target);
});

document.addEventListener('keydown', (event: KeyboardEvent) => {
    if (
        !(event.target instanceof Element) ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing
    )
        return;
    if (
        event.key === 'Escape' &&
        filtersActive() &&
        (event.target === filterSearch ||
            !event.target.closest('input, textarea, select, [contenteditable]'))
    ) {
        event.preventDefault();
        resetFilters();
        return;
    }
    if (event.target.closest('input, textarea, select, [contenteditable]')) return;
    if (event.key === '/') {
        event.preventDefault();
        filterSearch.focus();
    }
});

bootPanel();
