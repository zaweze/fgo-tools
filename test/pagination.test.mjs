import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_PAGE_SIZE,
    buildPaginationPages,
    renderPagination
} from '../public/modules/pagination.js';

test('通用分页每页显示 20 条', () => {
    assert.equal(DEFAULT_PAGE_SIZE, 20);
});

test('通用分页：总页数不超过 10 时显示全部页码', () => {
    assert.deepEqual(buildPaginationPages(0, 1), []);
    assert.deepEqual(buildPaginationPages(1, 1), [1]);
    assert.deepEqual(buildPaginationPages(10, 1), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.deepEqual(buildPaginationPages(10, 10), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('通用分页：超过 10 页时显示头 2、当前前后各 2、尾 2 三段', () => {
    assert.deepEqual(
        buildPaginationPages(30, 15),
        [1, 2, '...', 13, 14, 15, 16, 17, '...', 29, 30]
    );
    // 中间页码被省略时分段
    assert.deepEqual(
        buildPaginationPages(20, 10),
        [1, 2, '...', 8, 9, 10, 11, 12, '...', 19, 20]
    );
});

test('通用分页：相邻段之间没有省略页码时合并', () => {
    // 当前页靠近头部：头段 [1,2] 与中段 [1,3] / [3,7] 合并
    assert.deepEqual(buildPaginationPages(11, 1), [1, 2, 3, '...', 10, 11]);
    assert.deepEqual(
        buildPaginationPages(12, 5),
        [1, 2, 3, 4, 5, 6, 7, '...', 11, 12]
    );
    // 当前页靠近尾部：中段与尾段合并
    assert.deepEqual(buildPaginationPages(11, 11), [1, 2, '...', 9, 10, 11]);
    // 三段首尾相接时全部合并
    assert.deepEqual(buildPaginationPages(11, 2), [1, 2, 3, 4, '...', 10, 11]);
});

test('通用分页：当前页越界时按有效范围处理', () => {
    assert.deepEqual(buildPaginationPages(15, 0), [1, 2, 3, '...', 14, 15]);
    assert.deepEqual(buildPaginationPages(15, 99), [1, 2, '...', 13, 14, 15]);
});

test('通用分页：任意页数下都包含首页、末页与当前页', () => {
    for (const total of [11, 12, 20, 50, 100, 999]) {
        for (const current of [1, 2, 3, Math.ceil(total / 2), total - 2, total - 1, total]) {
            const items = buildPaginationPages(total, current);
            assert.equal(items[0], 1);
            assert.equal(items[items.length - 1], total);
            assert.ok(items.includes(current));
        }
    }
});

test('通用分页渲染器：上一页/下一页、省略号与跳转输入', () => {
    const created = [];
    const makeElement = (tagName) => {
        const element = {
            tagName: tagName.toUpperCase(),
            children: [],
            dataset: {},
            className: '',
            textContent: '',
            value: '',
            disabled: false,
            listeners: {},
            classList: {
                add(name) {
                    this._set = this._set || new Set();
                    this._set.add(name);
                },
                contains(name) {
                    return !!(this._set && this._set.has(name));
                }
            },
            setAttribute() {},
            appendChild(child) {
                this.children.push(child);
                return child;
            },
            addEventListener(type, listener) {
                (this.listeners[type] = this.listeners[type] || []).push(listener);
            }
        };
        created.push(element);
        return element;
    };
    const container = makeElement('div');
    container.innerHTML = '';
    container.ownerDocument = {createElement: makeElement};

    const changes = [];
    renderPagination(container, {
        totalPages: 30,
        currentPage: 15,
        onPageChange: page => changes.push(page)
    });

    const buttons = container.children.filter(child => child.tagName === 'BUTTON');
    const pageButtons = buttons.filter(button => button.dataset.page);
    assert.deepEqual(pageButtons.map(button => Number(button.dataset.page)), [1, 2, 13, 14, 15, 16, 17, 29, 30]);
    assert.equal(pageButtons.find(button => button.dataset.page === '15').classList.contains('active'), true);
    assert.equal(container.children.filter(child => child.className === 'pagination-ellipsis').length, 2);

    // 点击页码、上一页/下一页
    pageButtons.find(button => button.dataset.page === '16').listeners.click[0]();
    buttons[0].listeners.click[0]();
    buttons.find(button => button.textContent === '下一页').listeners.click[0]();
    assert.deepEqual(changes, [16, 14, 16]);

    // 跳转输入：点击跳转、回车跳转、越界钳制与空值忽略
    const jump = container.children.find(child => child.className === 'pagination-jump');
    const jumpInput = jump.children.find(child => child.className === 'pagination-jump-input');
    const jumpButton = jump.children.find(child => child.className === 'pagination-jump-btn');
    jumpInput.value = '30';
    jumpButton.listeners.click[0]();
    jumpInput.value = '2';
    jumpInput.listeners.keydown[0]({key: 'Enter', preventDefault() {}});
    jumpInput.value = '999';
    jumpButton.listeners.click[0]();
    jumpInput.value = '';
    jumpButton.listeners.click[0]();
    assert.deepEqual(changes, [16, 14, 16, 30, 2, 30]);
});
