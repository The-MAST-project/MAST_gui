(function () {
    window.planNewPage = function () {
        const validation = formValidationMixin();
        return {
            ...planCardsMixin(),
            ...validation,

            // requested_units lives above the cards, not in Details: pulled out of the card by init()
            unitsField: null,

            unitsText() {
                const v = this.plan ? this.plan.requested_units : null;
                return Array.isArray(v) ? v.join(' ') : (v || '');
            },

            // Specifiers are separated by whitespace ("mast01 ns:3,5"); a comma belongs to one specifier
            setUnits(text) {
                this.plan.requested_units = String(text || '').split(/\s+/).filter(Boolean);
            },

            hasUnits() {
                return !!this.plan && Array.isArray(this.plan.requested_units) && this.plan.requested_units.length > 0;
            },

            isFormValid() {
                return this.hasUnits() && this.seriesBlockers().length === 0 && validation.isFormValid.call(this);
            },

            submitBlockers() {
                const reasons = validation.submitBlockers.call(this);
                if (!this.hasUnits())
                    reasons.unshift('<span style="font-weight:700;font-style:italic">Requested units</span> is required');
                reasons.push(...this.seriesBlockers());
                return reasons;
            },

            loading: true,
            error: null,

            // plan data (from get_new_plan)
            plan: null,
            initialPlan: null,
            specDefaults: {},
            filter_options: (window.__PLAN_NEW_INIT || {}).filter_options || [],
            qth_filter_options: (window.__PLAN_NEW_INIT || {}).qth_filter_options || [],

            // Exposure series (edit side). A plan is kind-homogeneous; `_seriesKind` is the
            // chosen kind even before any series exists, so the kind selector has a value.
            seriesEditable: true,
            _seriesKind: 'science',

            // UI state
            cardErrors: {},   // { cardKey: string|null }

            async init() {
                const init = window.__PLAN_NEW_INIT || {};
                const meta = init.fieldMeta || {};
                const editUlid = init.editUlid || '';
                try {
                    let data;
                    if (editUlid) {
                        const plans = await ControlApi('/plans/get');
                        const all = [
                            ...(plans.submitted || []), ...(plans.pending || []),
                            ...(plans.in_progress || []), ...(plans.completed || []),
                            ...(plans.postponed || []), ...(plans.failed || []),
                            ...(plans.expired || []),
                        ];
                        data = all.find(p => p.ulid === editUlid) || null;
                        if (!data) throw new Error(`Plan ${editUlid} not found`);
                    } else {
                        data = await ControlApi('/plans/new');
                        if (!data) throw new Error('Backend returned no data — check console for details');
                        this.specDefaults = data.spec_defaults || {};
                        this.filter_options = data.filter_options || this.filter_options;
                        if (data.owner == null)
                            data.owner = init.currentUserUid || null;
                    }
                    this.plan = data;
                    // Series editor: adopt an existing plan's chosen kind (plans are homogeneous).
                    const s0 = data && data.spec && data.spec.settings && data.spec.settings.series && data.spec.settings.series[0];
                    if (s0 && s0.kind) this._seriesKind = s0.kind;
                    this.initialPlan = JSON.parse(JSON.stringify(data));
                    this.cards = this._buildCards(meta);
                    for (const card of this.cards) {
                        const i = card.fields.findIndex(f => f.name === 'requested_units');
                        if (i >= 0) this.unitsField = card.fields.splice(i, 1)[0];
                    }
                    this.cards.forEach(c => this.openCards[c.key] = false);
                } catch (e) {
                    this.error = 'Failed to load plan: ' + e;
                } finally {
                    this.loading = false;
                }
            },

            // Edit-mode overrides

            isEditable(field) {
                if (field.editable === false) return false;
                return true;
            },

            cardBorderClass(key) {
                if (this.cardErrors[key]) return 'border-danger';
                return '';
            },

            // Target name -> RA, Dec, magnitude, via control's /plans/resolve
            resolving: false,
            resolvedHint: '',

            canResolve(cardKey, field) {
                return cardKey === 'target' && field.name === 'name';
            },

            async resolveTargetName() {
                const name = (this.getFieldValue('target', 'name') || '').trim();
                if (!name || this.resolving) return;
                this.resolving = true;
                this.cardErrors.target = null;
                this.resolvedHint = '';
                try {
                    const r = await ControlApi('/plans/resolve?name=' + encodeURIComponent(name));
                    if (!r) {
                        this.cardErrors.target = `Could not resolve '${name}' (see console)`;
                        return;
                    }
                    this.setFieldValue('target', 'ra_hours', String(r.ra_hours));
                    this.setFieldValue('target', 'dec_degrees', String(r.dec_degrees));
                    this.setFieldValue('target', 'magnitude', r.magnitude ?? null);
                    this.resolvedHint = ['Resolved as ' + (r.canonical_name || r.name), r.constellation, r.object_type,
                        r.spectral_type ? 'type ' + r.spectral_type : null,
                        r.redshift != null ? 'z=' + r.redshift : null,
                        r.radial_velocity != null ? 'v=' + r.radial_velocity + ' km/s' : null,
                        r.magnitude != null ? 'V=' + r.magnitude : null, r.resolver].filter(Boolean).join(' · ');
                } finally {
                    this.resolving = false;
                }
            },

            setFieldValue(cardKey, fieldName, value, groupKey) {
                if (!this.plan) return;
                // The instrument drives the series editor (row shape, disperser, filter wheel).
                // Switching it mid-edit resets the exposure-series subsection (with a confirm).
                if (cardKey === 'spec' && fieldName === 'instrument') {
                    this.selectInstrument(value === '' ? null : value);
                    return;
                }
                // Coerce string values to number when field options are numeric
                const fieldMeta = this._findFieldMeta(cardKey, fieldName, groupKey);
                // "— choose —" is no value: null, not "" (which the server would refuse as an instrument)
                if (value === '' && fieldMeta && fieldMeta.widget === 'select') value = null;
                if (fieldMeta && fieldMeta.options && fieldMeta.options.length && typeof fieldMeta.options[0] === 'number' && value !== '' && value !== null) {
                    value = Number(value);
                }
                if (cardKey in this.plan && typeof this.plan[cardKey] === 'object') {
                    if (!this.plan[cardKey]) this.plan[cardKey] = {};
                    if (groupKey) {
                        if (!this.plan[cardKey][groupKey]) this.plan[cardKey][groupKey] = {};
                        this.plan[cardKey][groupKey][fieldName] = value;
                    } else {
                        this.plan[cardKey][fieldName] = value;
                    }

                } else {
                    this.plan[fieldName] = value;
                }

                this.validateByName(cardKey, fieldName, groupKey, value);
            },

            openDatePicker(cardKey, field, opt) {
                const current = this.getFieldValue(cardKey, field.name, field._groupKey);
                if (current !== opt) {
                    this.setModeValue(cardKey, field, opt);
                }
                this.$nextTick(() => {
                    const input = document.getElementById(`picker-${cardKey}-${field._uniqueName}-${opt}`);
                    if (input && input.showPicker) input.showPicker();
                });
            },

            setModeValue(cardKey, field, opt) {
                const groupKey = field._groupKey;
                const companionName = field.name.replace('_mode', '');
                this.setFieldValue(cardKey, field.name, opt, groupKey);
                this.setFieldValue(cardKey, companionName, null, groupKey);
                if (field.name === 'end_mode') {
                    this.setFieldValue(cardKey, 'end_after_nights', null, groupKey);
                }
            },

            _findFieldMeta(cardKey, fieldName, groupKey) {
                const card = this.cards.find(c => c.key === cardKey);
                if (!card) return null;
                return card.fields.find(f => f.name === fieldName && f._groupKey === groupKey) || null;
            },

            _getOriginalValue(cardKey, fieldName, groupKey) {
                if (!this.initialPlan) return null;
                const card = this.initialPlan[cardKey];
                if (card && typeof card === 'object') {
                    if (groupKey) return (card[groupKey] ?? {})[fieldName] ?? null;
                    return card[fieldName] ?? null;
                }
                return this.initialPlan[fieldName] ?? null;
            },

            // Edit-mode summary: show changed fields for details/constraints
            cardSummaryItems(card) {
                const key = card.key;

                if (key === 'target') {
                    const ra = this.getFieldValue('target', 'ra_hours');
                    const dec = this.getFieldValue('target', 'dec_degrees');
                    if (ra == null || dec == null)
                        return [{ message: 'Not set' }];

                    const name = this.getFieldValue('target', 'name');

                    const items = [];
                    items.push({ message: name || `(${ra}, ${dec})`, bold: true });
                    return items.map((item, i) =>
                        i < items.length - 1 && item.message ? { ...item, message: item.message + ',' } : item
                    );
                }

                if (key === 'spec') return this._specSummaryItems();

                if (key === '_details') {
                    const items = [];

                    const ownerUid = this.getFieldValue('_details', 'owner');
                    const ownerName = this._resolveUser(ownerUid)?.name || ownerUid;
                    if (ownerName) items.push({ message: ownerName, bold: true });

                    const merit = this.getFieldValue('_details', 'merit');
                    if (merit != null) items.push({ message: `Merit: ${merit}`, plain: true });

                    const autofocus = this.getFieldValue('_details', 'autofocus');
                    if (autofocus) items.push({ message: 'Autofocus', plain: true });

                    const units = this.getFieldValue('_details', 'requested_units');
                    const unitsList = Array.isArray(units) ? units.join(', ') : units;
                    if (unitsList) items.push({ message: unitsList, plain: true });

                    return items.length
                        ? items.map((item, i) => i < items.length - 1 ? { ...item, message: item.message + ',' } : item)
                        : [{ message: 'Default' }];
                }

                if (key === 'constraints') {
                    return this._constraintsSummaryItems();
                }

                return card.summaryFields.map(sf => ({
                    label: sf.label,
                    value: this.getFieldValue(key, sf.name, sf._groupKey),
                    unit: sf.unit,
                }));
            },

            _constraintsSummaryItems() {
                const items = [];

                // Moon
                const moonPhase = this.getFieldValue('constraints', 'max_phase', 'moon');
                const moonDist  = this.getFieldValue('constraints', 'min_distance', 'moon');
                if (moonPhase != null || moonDist != null) {
                    const parts = [];
                    if (moonPhase != null) parts.push(`${moonPhase}%`);
                    if (moonDist  != null) parts.push(`distance ${moonDist}\u00b0`);
                    items.push({ message: 'Moon', bold: true });
                    items.push({ message: parts.join(', '), plain: true });
                }

                // Airmass
                const airmass = this.getFieldValue('constraints', 'max', 'airmass');
                if (airmass != null) {
                    items.push({ message: 'Airmass', bold: true });
                    items.push({ message: String(airmass), plain: true });
                }

                // Time window — Start
                const startMode = this.getFieldValue('constraints', 'start_mode', 'time_window');
                const start     = this.getFieldValue('constraints', 'start', 'time_window');
                if (startMode && startMode !== 'Anytime' && start) {
                    items.push({ message: 'Start', bold: true });
                    items.push({ message: startMode === 'Date' ? String(start).substring(0, 10) : String(start).replace('T', ' ').substring(0, 16), plain: true });
                }

                // Time window — End
                const endMode     = this.getFieldValue('constraints', 'end_mode', 'time_window');
                const end         = this.getFieldValue('constraints', 'end', 'time_window');
                const afterNights = this.getFieldValue('constraints', 'end_after_nights', 'time_window');
                if (endMode && endMode !== 'Anytime') {
                    items.push({ message: 'End', bold: true });
                    if (endMode === 'After' && afterNights != null)
                        items.push({ message: `After ${afterNights} nights`, plain: true });
                    else if (end)
                        items.push({ message: endMode === 'Date' ? String(end).substring(0, 10) : String(end).replace('T', ' ').substring(0, 16), plain: true });
                }

                // Comma after each plain item that is followed by a bold item
                for (let i = 0; i < items.length - 1; i++) {
                    if (items[i].plain && items[i + 1] && items[i + 1].bold)
                        items[i] = { ...items[i], message: items[i].message + ',' };
                }

                return items.length ? items : [{ message: 'Default' }];
            },

            // ---- Exposure series (edit side) -----------------------------------------
            // The kind is tracked on `_seriesKind` (one source), so the kind radios bind to
            // something that exists even before any series does.
            seriesKind() { return this._seriesKind; },

            _blankSeries(kind) {
                const s = { kind: kind || 'science' };
                if (this.isHighspec()) s.disperser = 'Empty';
                s.number_of_exposures = 1;
                s.exposure_duration = null;
                if (kind === 'calibration') { s.lamp_on = true; s.filter = 'Empty'; }
                return s;
            },

            _ensureSettings() {
                const spec = this.plan.spec || (this.plan.spec = {});
                if (!spec.settings || typeof spec.settings !== 'object') spec.settings = { series: [] };
                if (!Array.isArray(spec.settings.series)) spec.settings.series = [];
            },

            // Is there anything a reset would discard? (switching is silent on a pristine seed)
            _seriesHasContent() {
                const series = this.seriesOf();
                if (series.length > 1) return true;
                return series.some(s =>
                    (s.exposure_duration != null && s.exposure_duration !== '') ||
                    (s.disperser && s.disperser !== 'Empty') ||
                    (s.number_of_exposures != null && Number(s.number_of_exposures) !== 1) ||
                    (s.kind === 'calibration' && s.filter && s.filter !== 'Empty')
                );
            },

            selectInstrument(value) {
                const spec = this.plan.spec || (this.plan.spec = {});
                const current = spec.instrument ?? null;
                if (value === current) return;
                if (this._seriesHasContent() && !window.confirm('Switching the instrument clears the exposure series. Continue?')) {
                    this._bounce(v => { spec.instrument = v; }, current);  // snap the <select> back
                    return;
                }
                spec.instrument = value;
                if (this.validateByName) this.validateByName('spec', 'instrument', undefined, value);
                if (value) {
                    this._ensureSettings();
                    spec.settings.series = [this._blankSeries(this._seriesKind)];
                } else {
                    spec.settings = null;
                }
            },

            selectSeriesKind(kind) {
                if (kind === this._seriesKind) return;
                if (this._seriesHasContent() && !window.confirm('Switching the kind clears the exposure series. Continue?')) {
                    this._bounce(v => { this._seriesKind = v; }, this._seriesKind);  // snap the radios back
                    return;
                }
                this._seriesKind = kind;
                if (this.specInstrument()) {
                    this._ensureSettings();
                    this.plan.spec.settings.series = [this._blankSeries(kind)];
                }
            },

            // Bounce a bound value through a non-matching placeholder so Alpine re-asserts the
            // native control's selection after a declined confirm (no DOM ref needed).
            _bounce(set, value) {
                set('__revert__');
                this.$nextTick(() => set(value));
            },

            addSeries() {
                if (!this.canAddSeries()) return;
                this._ensureSettings();
                this.plan.spec.settings.series.push(this._blankSeries(this._seriesKind));
            },

            removeSeries(i) {
                this._ensureSettings();
                const series = this.plan.spec.settings.series;
                series.splice(i, 1);
                if (series.length === 0) series.push(this._blankSeries(this._seriesKind));
            },

            setSeriesField(i, name, value) {
                this._ensureSettings();
                const s = this.plan.spec.settings.series[i];
                if (!s) return;
                if (name === 'number_of_exposures' || name === 'exposure_duration')
                    value = (value === '' || value == null || Number.isNaN(value)) ? null : Number(value);
                s[name] = value;
            },

            // Reasons the exposure series is not submittable (empty unless an instrument is set).
            seriesBlockers() {
                const reasons = [];
                const instr = this.specInstrument();
                if (!instr) return reasons;  // acquisition-only plan
                const series = this.seriesOf();
                if (!series.length) { reasons.push('<span style="font-weight:700;font-style:italic">Exposure series</span> is required'); return reasons; }
                series.forEach((s, i) => {
                    const n = i + 1;
                    if (instr === 'highspec' && (!s.disperser || s.disperser === 'Empty'))
                        reasons.push(`Series ${n}: choose a disperser`);
                    if (s.exposure_duration == null || !(Number(s.exposure_duration) > 0))
                        reasons.push(`Series ${n}: exposure duration required`);
                    if (!(Number(s.number_of_exposures) >= 1))
                        reasons.push(`Series ${n}: number of exposures must be ≥ 1`);
                    if (s.kind === 'calibration' && s.lamp_on && (!s.filter || s.filter === 'Empty'))
                        reasons.push(`Series ${n}: filter required when the lamp is on`);
                });
                return reasons;
            },

            isValid() {
                return this.isFormValid();
            },

            async submitPlan() {
                if (!this.isValid()) return;
                try {
                    const { filter_options, ...payload } = this.plan;
                    const result = await ControlApi('/plans/submit', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    });
                    if (result === null) {
                        this.error = 'Submission failed — check browser console for details.';
                        return;
                    }
                    // Land on the Submitted tab so the just-submitted plan is visible.
                    window.location.href = ((window.__PLAN_NEW_INIT || {}).plansUrl || '/plans/') + '#submitted';
                } catch (e) {
                    this.error = 'Submission failed: ' + e;
                }
            },
        };
    };
})();
