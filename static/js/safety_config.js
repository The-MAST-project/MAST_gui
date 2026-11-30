/**
 * The Configuration section of the safety Data page: a JSON browser (renderJsonTree.js) over the
 * `safety` document, collapsed by default.
 *
 * The page refreshes itself every 20 seconds by swapping its whole content, which rebuilds the tree
 * closed. So what the user had open is noted before the swap (as key paths) and opened again after.
 */
(function () {
    const TREE_ID = 'safety-config-tree';
    const DATA_ID = 'safety-config-json';
    let expanded = new Set();

    // Each node is <div.json-node><div [.json-collapsed]> <header with .json-toggle .json-key> <.json-children/></div></div>
    function walk(node, path, visit) {
        const container = node.firstElementChild;
        const children = container && container.querySelector(':scope > .json-children');
        if (!children) return;  // a leaf
        const keyEl = container.querySelector(':scope > div:first-child .json-key');
        const here = path.concat([keyEl ? keyEl.textContent.replace(/: $/, '') : '']);
        visit(here.join('/'), container);
        for (const child of children.children) walk(child, here, visit);
    }

    function remember() {
        expanded = new Set();
        const tree = document.getElementById(TREE_ID);
        if (!tree || !tree.firstElementChild) return;
        walk(tree.firstElementChild, [], (path, container) => {
            if (!container.classList.contains('json-collapsed')) expanded.add(path);
        });
    }

    function render() {
        const tree = document.getElementById(TREE_ID);
        const data = document.getElementById(DATA_ID);
        if (!tree || !data) return;
        renderJsonTree(tree, JSON.parse(data.textContent));  // closed
        if (!expanded.size) return;
        walk(tree.firstElementChild, [], (path, container) => {
            if (expanded.has(path)) container.querySelector(':scope > div:first-child .json-toggle').click();
        });
    }

    document.addEventListener('DOMContentLoaded', render);
    document.body.addEventListener('htmx:beforeSwap', remember);
    document.body.addEventListener('htmx:afterSettle', render);
})();
