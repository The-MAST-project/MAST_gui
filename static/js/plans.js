// Minimal plans page client logic
(function () {
    window.plansPage = function () {
        return {
            // Data arrays (PlansResponse)
            submitted: [],
            manual: [],
            inProgress: [],
            pending: [],
            completed: [],
            failed: [],
            expired: [],
            postponed: [],
            canceled: [],
            deleted: [],

            canManagePlans:  false,
            canSubmitPlans:  false,
            canExecutePlans: false,
            currentUserUid:  null,
            activeTab:       'pending',

            // ── scraping data (populated from PlansResponse.scraping_results) ─
            availableOwners:          [],   // [{name, uuid}]
            availableClassifications: [],   // list[str]
            availableUnits:           [],   // list[str]

            // ── per-tab filter state ─────────────────────────────────────────
            // Each entry: { open, active, criteria: { approved, autofocus, too,
            //   owners, classifications, units, meritOp, meritVal,
            //   timeFrom, timeTo } }
            _mkFilter() {
                return {
                    open: false,
                    criteria: {
                        approved:        { enabled: false, value: true },
                        autofocus:       { enabled: false, value: true },
                        too:             { enabled: false, value: true },
                        notValid:        { enabled: false },
                        owners:          { enabled: false, values: [] },
                        classifications: { enabled: false, values: [] },
                        units:           { enabled: false, values: [] },
                        merit:           { enabled: false, op: '>=', val: 1 },
                        timeFrom:        { enabled: false, value: '' },
                        timeTo:          { enabled: false, value: '' },
                    },
                };
            },
            filters: {},    // keyed by tab name, populated in init()

            // ── per-tab selection state ──────────────────────────────────────
            selected: {},   // keyed by tab name → Array of ulids
            expanded: {},   // keyed by ulid → true once accordion has been opened

            ownerName(uid) {
                if (!uid) return 'n/a';
                const o = ((window.__PLANS_INIT || {}).owners || {})[uid];
                return o ? o.name : uid;
            },
            ownerUrl(uid) {
                if (!uid) return '#';
                const o = ((window.__PLANS_INIT || {}).owners || {})[uid];
                return o ? o.url : '#';
            },

            init() {
                // initialize capability from server-provided object
                try {
                    this.canManagePlans  = window.__PLANS_INIT && window.__PLANS_INIT.canManagePlans  === true;
                    this.canSubmitPlans  = window.__PLANS_INIT && window.__PLANS_INIT.canSubmitPlans  === true;
                    this.canExecutePlans = window.__PLANS_INIT && window.__PLANS_INIT.canExecutePlans === true;
                    this.currentUserUid  = (window.__PLANS_INIT || {}).currentUserUid || null;
                } catch (e) {
                    this.canManagePlans = false;
                    this.canSubmitPlans = false;
                }
                // Pre-populate filter options from server-embedded scraping results
                const sr = (window.__PLANS_INIT || {}).scrapingResults || {};
                this.availableOwners          = sr.owners               || [];
                this.availableClassifications = sr.known_classifications || sr.classifications || [];
                this.availableUnits           = sr.known_units            || [];

                const TABS = ['submitted','manual','pending','completed','postponed','expired','failed','canceled','deleted'];
                TABS.forEach(t => {
                    this.filters[t]  = this._mkFilter();
                    this.selected[t] = [];
                });
                // track active tab for funnel visibility
                document.getElementById('plansTabs')?.addEventListener('shown.bs.tab', (e) => {
                    const target = e.target.getAttribute('data-bs-target') || '';
                    this.activeTab = target.replace('#pane-', '');
                });
                // Open a tab named in the URL hash (e.g. after submitting a new plan we land on
                // …/plans/#submitted). Falls back to the template's default (pending).
                const wantedTab = (location.hash || '').replace(/^#/, '');
                if (TABS.includes(wantedTab)) {
                    const btn = document.getElementById('tab-' + wantedTab);
                    if (btn && window.bootstrap && bootstrap.Tab) bootstrap.Tab.getOrCreateInstance(btn).show();
                    this.activeTab = wantedTab;
                }
                this.fetchPlans();
            },

            async fetchPlans() {
                try {
                    console.log('Fetching plans...');
                    const r = await ControlApi('/plans/get');
                    const data = await r;
                    console.log('Plans data received:', data);
                    // Expect data shaped like PlansResponse
                    this.submitted = data.submitted || [];
                    this.manual = data.manual || [];
                    this.inProgress = data.in_progress || data.inProgress || [];
                    this.pending = data.pending || [];
                    this.completed = data.completed || [];
                    this.failed = data.failed || [];
                    this.expired = data.expired || [];
                    this.postponed = data.postponed || [];
                    this.canceled = data.canceled || [];
                    this.deleted = data.deleted || [];
                    this.inProgress.forEach(p => p._tab = this.findTabForUlid(p.ulid));

                    // refresh scraping data from live API response
                    const sr = data.scraping_results || {};
                    if (sr.owners)                                        this.availableOwners          = sr.owners;
                    if (sr.known_classifications || sr.classifications)   this.availableClassifications = sr.known_classifications || sr.classifications;
                    if (sr.known_units)                                   this.availableUnits           = sr.known_units;

                    // reset selection on every load
                    Object.keys(this.selected).forEach(t => this.selected[t] = []);
                } catch (err) {
                    console.error('Failed to fetch plans:', err);
                    this.submitted = this.manual = this.inProgress = this.pending = this.completed = this.failed = this.expired = this.postponed = this.canceled = this.deleted = [];
                }
            },

            /**
             * Render a collapsible JSON tree into element `el` for object `obj`.
             * Called from the template via x-init="renderJsonTree($el, p)".
             */
            renderJsonTree(el, obj) {
                // clear
                el.innerHTML = '';
                try {
                    const root = this._createTreeNode(null, obj);
                    el.appendChild(root);
                } catch (e) {
                    // fallback to preformatted JSON
                    const pre = document.createElement('pre');
                    pre.textContent = JSON.stringify(obj, null, 2);
                    el.appendChild(pre);
                }
            },

            _createTreeNode(key, value) {
                const wrapper = document.createElement('div');
                wrapper.className = 'json-node';

                const isObj = value && typeof value === 'object' && !Array.isArray(value);
                const isArr = Array.isArray(value);

                if (isObj || isArr) {
                    // collapsible node
                    const header = document.createElement('div');
                    header.style.display = 'flex';
                    header.style.alignItems = 'center';

                    const toggle = document.createElement('span');
                    toggle.className = 'json-toggle';
                    toggle.tabIndex = 0;
                    toggle.textContent = '▸'; // closed

                    const keySpan = document.createElement('span');
                    keySpan.className = 'json-key';
                    keySpan.textContent = key !== null ? key + ': ' : '';

                    const typeSpan = document.createElement('span');
                    typeSpan.className = 'json-type';
                    typeSpan.textContent = isArr ? `[${value.length}]` : '{ }';

                    header.appendChild(toggle);
                    header.appendChild(keySpan);
                    header.appendChild(typeSpan);

                    const children = document.createElement('div');
                    children.className = 'json-children';
                    // populate children
                    if (isArr) {
                        for (let i = 0; i < value.length; i++) {
                            children.appendChild(this._createTreeNode(i, value[i]));
                        }
                    } else {
                        for (const k of Object.keys(value)) {
                            children.appendChild(this._createTreeNode(k, value[k]));
                        }
                    }

                    // initial collapsed
                    const container = document.createElement('div');
                    container.className = 'json-collapsed';
                    container.appendChild(header);
                    container.appendChild(children);

                    const toggleFn = () => {
                        const opened = toggle.textContent === '▾';
                        toggle.textContent = opened ? '▸' : '▾';
                        if (container.classList.contains('json-collapsed')) {
                            container.classList.remove('json-collapsed');
                        } else {
                            container.classList.add('json-collapsed');
                        }
                    };
                    toggle.addEventListener('click', toggleFn);
                    toggle.addEventListener('keydown', (ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggleFn(); }
                    });

                    wrapper.appendChild(container);
                } else {
                    // leaf node
                    const line = document.createElement('div');
                    const k = document.createElement('span');
                    k.className = 'json-key';
                    k.textContent = key !== null ? (key + ': ') : '';
                    const v = document.createElement('span');
                    const t = typeof value;
                    v.className = 'json-value ' + (t === 'string' ? 'string' : t === 'number' ? 'number' : t === 'boolean' ? 'boolean' : '');
                    v.textContent = (value === null) ? 'null' : String(value);
                    line.appendChild(k);
                    line.appendChild(v);
                    wrapper.appendChild(line);
                }
                return wrapper;
            },

            // Attempt to locate the tab that contains a given ULID
            findTabForUlid(ulid) {
                // search arrays
                if ((this.submitted || []).some(p => p.ulid === ulid)) return 'submitted';
                if ((this.manual || []).some(p => p.ulid === ulid)) return 'manual';
                if ((this.pending || []).some(p => p.ulid === ulid)) return 'pending';
                if ((this.completed || []).some(p => p.ulid === ulid)) return 'completed';
                if ((this.postponed || []).some(p => p.ulid === ulid)) return 'postponed';
                if ((this.expired || []).some(p => p.ulid === ulid)) return 'expired';
                if ((this.failed || []).some(p => p.ulid === ulid)) return 'failed';
                if ((this.canceled || []).some(p => p.ulid === ulid)) return 'canceled';
                if ((this.deleted || []).some(p => p.ulid === ulid)) return 'deleted';
                return 'pending';
            },

            // ── plan validation ──────────────────────────────────────────────

            planErrors(p) {
                const meta = (window.__PLANS_INIT || {}).fieldMeta || {};
                const ctx = { ...planCardsMixin(), plan: p, openCards: {} };
                const cards = ctx._buildCards.call(ctx, meta);
                // A plan includes only the sections it actually has: a target-less plan is not
                // judged on the target/constraints/details cards, and a plan with no instrument
                // is not judged on the spec card.
                const hasTarget = p.target != null;
                const hasSpec = !!(p.spec && p.spec.instrument);
                const skip = key => (['target', 'constraints', '_details'].includes(key) && !hasTarget) || (key === 'spec' && !hasSpec);
                const errors = [];
                for (const card of cards) {
                    if (skip(card.key)) continue;
                    for (const field of card.fields) {
                        if (!ctx.isFieldRequired.call(ctx, card.key, field)) continue;
                        const v = ctx.getFieldValue.call(ctx, card.key, field.name, field._groupKey);
                        if (v === null || v === undefined || v === '')
                            errors.push(`<span style="font-weight:700;font-style:italic">${field.label}</span> is required`);
                    }
                }
                return errors;
            },

            planValid(p) { return this.planErrors(p).length === 0; },

            /**
             * The Instrument column of the plans list: what the spectrograph does for the plan.
             *   no instrument   Acquisition (with guiding) only, or Acquisition only when target.with_guiding is false
             *   highspec        highspec: <disperser> <n>×<duration>s per series (e.g. "Ca 1×10s, Mg 2×20s")
             *   deepspec        deepspec: <n>×<duration>s
             * A calibration series also shows its lamp (ThAr/qTh) + filter. A highspec series
             * whose grating is not yet chosen shows "?" for the disperser.
             */
            instrumentSummary(p, markup = false) {
                // `markup`: the values in <b>, HTML-escaped, for x-html; otherwise plain text (a tooltip)
                const esc = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                const b = v => markup ? '<b>' + esc(v) + '</b>' : String(v);
                const spec = (p && p.spec) || {};
                if (!spec.instrument) {
                    // with_guiding defaults to true, like the acquisition's handover to the guider
                    const withGuiding = !((p && p.target) && p.target.with_guiding === false);
                    return withGuiding ? 'Acquisition (with guiding) only' : 'Acquisition only';
                }

                const name = b(String(spec.instrument).toLowerCase());
                const isHigh = spec.instrument === 'highspec';
                const series = (spec.settings && Array.isArray(spec.settings.series)) ? spec.settings.series : [];
                if (!series.length) return name;

                const desc = s => {
                    const bits = [];
                    if (isHigh) bits.push(b((s.disperser && s.disperser !== 'Empty') ? s.disperser : '?'));
                    const n = s.number_of_exposures, d = s.exposure_duration;
                    bits.push(b(n == null ? '?' : n) + '×' + b(d == null ? '?' : d) + 's');
                    if (s.calibration)
                        bits.push((isHigh ? 'ThAr' : 'qTh') + (s.filter && s.filter !== 'Empty' ? ' ' + b(s.filter) : ''));
                    return bits.join(' ');
                };

                return name + ': ' + series.map(desc).join(', ');
            },

            // Whether any of the plan's exposure series is a calibration (drives the beaker marker).
            hasCalibration(p) {
                const spec = (p && p.spec) || {};
                const series = (spec.settings && spec.settings.series) || [];
                return !!spec.instrument && series.some(s => s.calibration);
            },

            // "Requested units: mast01, ns:3,5", or '' when the plan has none
            unitsLine(p) {
                const list = this.unitsList(p);
                return list ? 'Requested units: ' + list : '';
            },

            unitsList(p) {
                const u = p && p.requested_units;
                return (Array.isArray(u) ? u : (u ? [u] : [])).join(', ');
            },

            planValidTooltip(p) {
                const errs = this.planErrors(p);
                return errs.length
                    ? '<ul class="mb-0 ps-3">' + errs.map(e => `<li>${e}</li>`).join('') + '</ul>'
                    : 'Valid';
            },

            isOwner(plan) {
                return this.currentUserUid && plan.owner === this.currentUserUid;
            },

            editPlan(ulid) {
                const base = ((window.__PLANS_INIT || {}).editPlanUrl || '').replace('ULID_PLACEHOLDER', ulid);
                window.location.href = base;
            },

            // ── low-level plan API call (all transition endpoints accept a JSON array of ulids) ──
            _planPost(endpoint, ulids) {
                return ControlApi(`/plans/${endpoint}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(ulids),
                });
            },
            _planDelete(endpoint, ulids) {
                return ControlApi(`/plans/${endpoint}`, {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(ulids),
                });
            },

            // Approve, revive, postpone and delete record who acted: the user the GUI knows
            _by() {
                return '?by=' + encodeURIComponent(this.ownerName(this.currentUserUid));
            },

            // Helpers to perform actions, then refresh
            // `&state=<tab>` scopes the action to the row's folder: a manual plan's run copies
            // share its ULID across folders, so control must be told which one to act on.
            _state(state) { return state ? '&state=' + encodeURIComponent(state) : ''; },

            async executePlan(ulid, state) {
                if (!confirm('Execute plan ' + ulid + '?')) return;
                try { await this._planPost('execute' + this._by() + this._state(state), [ulid]); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

            async approvePlan(ulid, state) {
                if (!confirm('Approve plan ' + ulid + '?')) return;
                try { await this._planPost('approve' + this._by() + this._state(state), [ulid]); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

            async revivePlan(ulid, state) {
                if (!confirm('Revive plan ' + ulid + '?')) return;
                try { await this._planPost('revive' + this._by() + this._state(state), [ulid]); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

            async postponePlan(ulid, state) {
                if (!confirm('Postpone plan ' + ulid + '?')) return;
                try { await this._planPost('postpone' + this._by() + this._state(state), [ulid]); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

            // Show file: fetch the plan's raw TOML and open the colorized modal.
            async showPlanFile(ulid, state) {
                try {
                    const r = await ControlApi('/plans/toml/' + encodeURIComponent(ulid) + '?state=' + encodeURIComponent(state || ''));
                    if (!r) { this.fileModal = { title: ulid, path: '', html: '<span class="text-danger">Could not load the file.</span>' }; }
                    else { this.fileModal = { title: r.filename || ulid, path: r.share_path || '', html: this._colorizeToml(r.toml || '') }; }
                } catch (e) {
                    this.fileModal = { title: ulid, path: '', html: '<span class="text-danger">' + String(e) + '</span>' };
                }
                bootstrap.Modal.getOrCreateInstance(document.getElementById('plan-file-modal')).show();
            },

            // A tiny line-based TOML highlighter (no new dependency): comments, [sections],
            // [[arrays]] and key = value with typed values.
            fileModal: { title: '', path: '', html: '' },
            _colorizeToml(text) {
                const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                const val = v => {
                    v = v.trim();  // already HTML-escaped by the split below
                    let cls = 'tv-other';
                    if (/^(true|false)$/.test(v)) cls = 'tv-bool';
                    else if (/^-?\d+(\.\d+)?$/.test(v)) cls = 'tv-num';
                    else if (/^["'].*["']$/.test(v)) cls = 'tv-str';
                    return '<span class="' + cls + '">' + v + '</span>';
                };
                return esc(text).split('\n').map(raw => {
                    const line = raw;  // already escaped
                    if (/^\s*#/.test(line)) return '<span class="tv-comment">' + line + '</span>';
                    if (/^\s*\[\[?.*\]\]?\s*$/.test(line)) return '<span class="tv-section">' + line + '</span>';
                    const m = line.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*=\s*)(.*)$/);
                    if (m) return m[1] + '<span class="tv-key">' + m[2] + '</span>' + m[3] + val(m[4]);
                    return line;
                }).join('\n');
            },

            // Control runs one workload at a time and stops it with one verb, PUT /abort, which
            // reaches every unit and the spectrograph through their own abort. There is no
            // per-plan cancel any more (control acquisition design 6.6).
            async abortWorkload() {
                if (!confirm('Abort the plan in progress? Every unit and the spectrograph working on it stop.')) return;
                try { await ControlApi('/abort', { method: 'PUT' }); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

            async deletePlan(ulid, state) {
                if (!confirm('Delete plan ' + ulid + '? This cannot be undone.')) return;
                try { await this._planDelete('delete' + this._by() + this._state(state), [ulid]); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

            // When an in-progress plan link is clicked: switch tab and open accordion
            selectPlan(ulid, tab) {
                try {
                    // activate tab via Bootstrap
                    const tabBtn = document.querySelector(`#tab-${tab}`);
                    if (tabBtn) {
                        // use Bootstrap's Tab API if available
                        if (window.bootstrap && bootstrap.Tab) {
                            const bsTab = new bootstrap.Tab(tabBtn);
                            bsTab.show();
                        } else {
                            tabBtn.click();
                        }
                    }
                    // after the tab is visible, try to expand accordion entry
                    requestAnimationFrame(() => {
                        // find any element in DOM with data-plan-ulid matching
                        const selector = `[data-plan-ulid="${ulid}"]`;
                        const item = document.querySelector(selector);
                        if (!item) {
                            // maybe the ULID has characters used in id - fallback search
                            const els = document.querySelectorAll('[data-plan-ulid]');
                            for (let e of els) {
                                if (e.getAttribute('data-plan-ulid') === ulid) { item = e; break; }
                            }
                        }
                        if (!item) return;
                        // find the collapse target inside the accordion-item
                        const collapse = item.querySelector('.accordion-collapse');
                        if (collapse && !collapse.classList.contains('show')) {
                            try {
                                if (window.bootstrap && bootstrap.Collapse) {
                                    new bootstrap.Collapse(collapse, { show: true });
                                } else {
                                    collapse.classList.add('show');
                                }
                            } catch (e) {
                                collapse.classList.add('show');
                            }
                        }
                        // scroll into view
                        item.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    });
                } catch (e) {
                    console.warn('selectPlan error', e);
                }
            },

            // Formatting helper for JSON display (kept for fallback/debug)
            formatJSON(obj) {
                try {
                    return JSON.stringify(obj, null, 2);
                } catch (e) {
                    return String(obj);
                }
            },

            // helper used when building in-progress links if tab unknown
            getTabForPlan(p) {
                return this.findTabForUlid(p.ulid);
            },

            // ── filtering ────────────────────────────────────────────────────

            // When the plan was last handled: its newest event. A plan with none sorts last.
            _lastHandled(p) {
                const times = (p.events || []).map(e => Date.parse(e.when)).filter(t => !isNaN(t));
                return times.length ? Math.max(...times) : -Infinity;
            },

            // Most recently handled first (Array.sort is stable, so ties keep their order)
            filteredPlans(tab) {
                const list = [...(this[tab] || [])].sort((a, b) => this._lastHandled(b) - this._lastHandled(a));
                const f = (this.filters[tab] || {}).criteria;
                if (!f) return list;
                return list.filter(p => this._matchesCriteria(p, f));
            },

            isFiltered(tab) {
                const f = (this.filters[tab] || {}).criteria;
                if (!f) return false;
                return Object.values(f).some(c => c.enabled);
            },

            clearFilter(tab) {
                this.filters[tab] = this._mkFilter();
                this.selected[tab] = [];
            },

            _matchesCriteria(p, f) {
                // Boolean: approved / autofocus / too
                for (const key of ['approved', 'autofocus', 'too']) {
                    const c = f[key];
                    if (!c.enabled) continue;
                    if (!!p[key] !== c.value) return false;
                }
                // Not valid
                if (f.notValid?.enabled) {
                    if (this.planValid(p)) return false;
                }
                // Owner
                if (f.owners.enabled && f.owners.values.length) {
                    if (!f.owners.values.includes(p.owner)) return false;
                }
                // Classification
                if (f.classifications.enabled && f.classifications.values.length) {
                    const cls = p.target?.science?.classification || null;
                    if (!f.classifications.values.includes(cls)) return false;
                }
                // Requested units (any match). A plan for "any" units matches every unit.
                if (f.units.enabled && f.units.values.length) {
                    const ru = p.requested_units ?? [];
                    if (ru !== 'any' && !f.units.values.some(u => [].concat(ru).includes(u))) return false;
                }
                // Merit
                if (f.merit.enabled) {
                    const m = p.merit ?? null;
                    if (m === null) return false;
                    const v = Number(f.merit.val);
                    if (f.merit.op === '>=' && !(m >= v)) return false;
                    if (f.merit.op === '<=' && !(m <= v)) return false;
                    if (f.merit.op === '='  && !(m === v)) return false;
                }
                // Time window overlap
                const tw = p.constraints?.time_window;
                if (f.timeFrom.enabled && f.timeFrom.value) {
                    const filterFrom = new Date(f.timeFrom.value);
                    const planEnd    = tw?.end   ? new Date(tw.end)   : null;
                    // plan ends before filter starts → no overlap
                    if (planEnd && planEnd < filterFrom) return false;
                    // plan has no end and no start (open-ended) → include
                }
                if (f.timeTo.enabled && f.timeTo.value) {
                    const filterTo   = new Date(f.timeTo.value);
                    const planStart  = tw?.start ? new Date(tw.start) : null;
                    // plan starts after filter ends → no overlap
                    if (planStart && planStart > filterTo) return false;
                }
                return true;
            },

            // ── selection ────────────────────────────────────────────────────

            isSelected(tab, ulid)    { return (this.selected[tab] || []).includes(ulid); },
            selectedCount(tab)       { return (this.selected[tab] || []).length; },
            anySelected(tab)         {
                return this.selectedCount(tab) > 0 ||
                       (this.isFiltered(tab) && this.filteredPlans(tab).length > 0);
            },
            // Returns ulids to act on: explicit selection, or all filtered plans as fallback
            _targetUlids(tab) {
                const manual = this.selected[tab] || [];
                if (manual.length > 0) return manual;
                if (this.isFiltered(tab)) return this.filteredPlans(tab).map(p => p.ulid);
                return [];
            },

            toggleSelect(tab, ulid) {
                const arr = this.selected[tab] || [];
                const idx = arr.indexOf(ulid);
                if (idx >= 0) arr.splice(idx, 1); else arr.push(ulid);
                this.selected[tab] = [...arr]; // new array reference triggers Alpine reactivity
            },

            // master checkbox: null=indeterminate, true=all, false=none
            masterCheckState(tab) {
                const filtered = this.filteredPlans(tab);
                const n = filtered.filter(p => this.isSelected(tab, p.ulid)).length;
                if (n === 0) return false;
                if (n === filtered.length) return true;
                return null; // indeterminate
            },

            toggleMaster(tab) {
                const filtered = this.filteredPlans(tab);
                const state    = this.masterCheckState(tab);
                const cur      = new Set(this.selected[tab] || []);
                if (state === true) {
                    filtered.forEach(p => cur.delete(p.ulid));
                } else {
                    filtered.forEach(p => cur.add(p.ulid));
                }
                this.selected[tab] = [...cur];
            },

            // ── bulk actions ─────────────────────────────────────────────────

            async bulkApprove(tab) {
                const ulids = this._targetUlids(tab);
                if (!ulids.length) return;
                if (!confirm(`Approve ${ulids.length} plan(s)?`)) return;
                try { await this._planPost('approve' + this._by() + this._state(tab), ulids); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

            async bulkPostpone(tab) {
                const ulids = this._targetUlids(tab);
                if (!ulids.length) return;
                if (!confirm(`Postpone ${ulids.length} plan(s)?`)) return;
                try { await this._planPost('postpone' + this._by() + this._state(tab), ulids); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

            async bulkRevive(tab) {
                const ulids = this._targetUlids(tab);
                if (!ulids.length) return;
                if (!confirm(`Revive ${ulids.length} plan(s)?`)) return;
                try { await this._planPost('revive' + this._by() + this._state(tab), ulids); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

            async bulkDelete(tab) {
                const ulids = this._targetUlids(tab);
                if (!ulids.length) return;
                if (!confirm(`Delete ${ulids.length} plan(s)? This cannot be undone.`)) return;
                try { await this._planDelete('delete' + this._by() + this._state(tab), ulids); } catch (e) { console.warn(e); }
                await this.fetchPlans();
            },

        };
    };
    // If Alpine is not used, expose a global helper for manual calls
    window.plansPageSelect = function (ulid, tab) {
        try {
            const comp = document.querySelector('[x-data="plansPage()"]');
            if (!comp) return;
            const scope = comp.__x ? comp.__x.$data : (window._plansPageInstance || null);
            if (scope && typeof scope.selectPlan === 'function') scope.selectPlan(ulid, tab);
        } catch (e) { console.warn(e); }
    };
})();
