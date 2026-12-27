// 通用分页：每页条数、页码分段规则与分页条渲染（从者图鉴 / 概念礼装图鉴共用）

export const DEFAULT_PAGE_SIZE = 20;

/**
 * 计算分页条要展示的页码：
 * - 总页数 <= 10：显示全部页码；
 * - 总页数 > 10：显示「头 2」「当前页及前后各 2」「尾 2」三段，段间用 '...' 隔开；
 *   相邻段之间若没有省略的页码则合并（例如当前页靠近头部时，头段与中段合并）。
 * 返回数组元素为页码数字或字符串 '...'。
 */
export function buildPaginationPages(totalPages, currentPage) {
    const total = Math.max(0, Math.floor(Number(totalPages) || 0));
    if (total === 0) return [];
    const current = Math.min(Math.max(1, Math.floor(Number(currentPage) || 1)), total);
    if (total <= 10) {
        return Array.from({length: total}, (_, index) => index + 1);
    }

    const segments = [
        [1, 2],
        [current - 2, current + 2],
        [total - 1, total]
    ];
    const merged = [];
    for (const [rawStart, rawEnd] of segments) {
        const start = Math.max(1, Math.min(total, rawStart));
        const end = Math.max(1, Math.min(total, rawEnd));
        if (start > end) continue;
        const last = merged[merged.length - 1];
        if (last && start <= last[1] + 1) {
            last[1] = Math.max(last[1], end);
        } else {
            merged.push([start, end]);
        }
    }

    const items = [];
    merged.forEach(([start, end], index) => {
        if (index > 0) items.push('...');
        for (let page = start; page <= end; page++) items.push(page);
    });
    return items;
}

/**
 * 渲染通用分页条：上一页、页码/省略号、下一页，以及输入页码跳转。
 * @param {Element} container 分页容器
 * @param {{totalPages: number, currentPage: number, onPageChange: (page: number) => void}} options
 */
export function renderPagination(container, options = {}) {
    if (!container) return;
    const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return;
    const totalPages = Math.max(0, Math.floor(Number(options.totalPages) || 0));
    const currentPage = Math.min(
        Math.max(1, Math.floor(Number(options.currentPage) || 1)),
        Math.max(1, totalPages)
    );
    const onPageChange = typeof options.onPageChange === 'function' ? options.onPageChange : () => {};

    container.innerHTML = '';
    if (totalPages <= 0) return;

    const goToPage = (page) => {
        const target = Math.min(Math.max(1, Math.floor(Number(page) || 1)), totalPages);
        if (target !== currentPage) onPageChange(target);
    };

    const prevButton = doc.createElement('button');
    prevButton.type = 'button';
    prevButton.textContent = '上一页';
    prevButton.disabled = currentPage <= 1;
    prevButton.addEventListener('click', () => goToPage(currentPage - 1));
    container.appendChild(prevButton);

    for (const item of buildPaginationPages(totalPages, currentPage)) {
        if (item === '...') {
            const ellipsis = doc.createElement('span');
            ellipsis.className = 'pagination-ellipsis';
            ellipsis.textContent = '...';
            ellipsis.setAttribute('aria-hidden', 'true');
            container.appendChild(ellipsis);
            continue;
        }
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = String(item);
        button.dataset.page = String(item);
        if (item === currentPage) {
            button.classList.add('active');
            button.setAttribute('aria-current', 'page');
        }
        button.addEventListener('click', () => goToPage(item));
        container.appendChild(button);
    }

    const nextButton = doc.createElement('button');
    nextButton.type = 'button';
    nextButton.textContent = '下一页';
    nextButton.disabled = currentPage >= totalPages;
    nextButton.addEventListener('click', () => goToPage(currentPage + 1));
    container.appendChild(nextButton);

    const jump = doc.createElement('span');
    jump.className = 'pagination-jump';
    const leadLabel = doc.createElement('span');
    leadLabel.textContent = '跳至';
    jump.appendChild(leadLabel);
    const jumpInput = doc.createElement('input');
    jumpInput.type = 'number';
    jumpInput.className = 'pagination-jump-input';
    jumpInput.min = '1';
    jumpInput.max = String(totalPages);
    jumpInput.step = '1';
    jumpInput.inputMode = 'numeric';
    jumpInput.placeholder = String(currentPage);
    jumpInput.setAttribute('aria-label', '跳转页码');
    jump.appendChild(jumpInput);
    const tailLabel = doc.createElement('span');
    tailLabel.textContent = '页';
    jump.appendChild(tailLabel);
    const jumpButton = doc.createElement('button');
    jumpButton.type = 'button';
    jumpButton.className = 'pagination-jump-btn';
    jumpButton.textContent = '跳转';
    jump.appendChild(jumpButton);

    const doJump = () => {
        const raw = jumpInput.value.trim();
        if (raw === '') return;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return;
        jumpInput.value = '';
        goToPage(Math.floor(parsed));
    };
    jumpButton.addEventListener('click', doJump);
    jumpInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            doJump();
        }
    });
    container.appendChild(jump);
}
