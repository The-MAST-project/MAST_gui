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
                if (!this.targetAcquisition && !this.spectrograph) return false;
                if (this.targetAcquisition && !this.hasUnits()) return false;
                if (this.spectrograph && this.seriesBlockers().length) return false;
                return validation.isFormValid.call(this);
            },

            submitBlockers() {
                const reasons = validation.submitBlockers.call(this);
                if (!this.targetAcquisition && !this.spectrograph)
                    reasons.unshift('Choose <span style="font-weight:700;font-style:italic">target acquisition</span> and/or <span style="font-weight:700;font-style:italic">spectrograph</span>');
                if (this.targetAcquisition && !this.hasUnits())
                    reasons.unshift('<span style="font-weight:700;font-style:italic">Requested units</span> is required');
                if (this.spectrograph) reasons.push(...this.seriesBlockers());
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

            // Exposure series (edit side): each series carries its own `calibration` toggle.
            seriesEditable: true,

            // Which sections the plan includes (GUI state; inferred into target/spec on submit).
            targetAcquisition: true,
            spectrograph: false,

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
                    // Infer the section checkboxes from the plan: a target present means
                    // acquisition; an instrument means spectrograph.
                    this.targetAcquisition = data.target != null;
                    this.spectrograph = !!(data.spec && data.spec.instrument);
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
            // Each series is independent; `calibration` is a per-series toggle (lamp + filter).

            _blankSeries() {
                const s = {};
                if (this.isHighspec()) s.disperser = 'Empty';
                s.number_of_exposures = 1;
                s.exposure_duration = null;
                s.calibration = false;
                s.filter = 'Empty';
                return s;
            },

            _ensureSettings() {
                const spec = this.plan.spec || (this.plan.spec = {});
                if (!spec.settings || typeof spec.settings !== 'object') spec.settings = { series: [] };
                if (!Array.isArray(spec.settings.series)) spec.settings.series = [];
            },

            // Is there anything a reset would discard? (switching instrument is silent on a pristine seed)
            _seriesHasContent() {
                const series = this.seriesOf();
                if (series.length > 1) return true;
                return series.some(s =>
                    (s.exposure_duration != null && s.exposure_duration !== '') ||
                    (s.disperser && s.disperser !== 'Empty') ||
                    (s.number_of_exposures != null && Number(s.number_of_exposures) !== 1) ||
                    !!s.calibration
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
                    spec.settings.series = [this._blankSeries()];
                } else {
                    spec.settings = null;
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
                this.plan.spec.settings.series.push(this._blankSeries());
            },

            removeSeries(i) {
                this._ensureSettings();
                const series = this.plan.spec.settings.series;
                series.splice(i, 1);
                if (series.length === 0) series.push(this._blankSeries());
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
                if (!instr) return ['Choose a spectrograph <span style="font-weight:700;font-style:italic">instrument</span>'];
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
                    if (s.calibration && (!s.filter || s.filter === 'Empty'))
                        reasons.push(`Series ${n}: a calibration series needs a filter`);
                });
                return reasons;
            },

            // ---- Preamble (name / execution / section checkboxes) --------------------
            planName() { return (this.plan && this.plan.name) || ''; },
            setPlanName(v) { if (this.plan) this.plan.name = v || null; },
            planExecution() { return (this.plan && this.plan.execution) || 'scheduled'; },
            setExecution(v) { if (this.plan) this.plan.execution = v; },

            setSection(which, on) {
                if (which === 'target') this.targetAcquisition = on;
                else if (which === 'spec') this.spectrograph = on;
            },

            // The preamble checkboxes gate the sections: spec with "spectrograph", the
            // acquisition sections (target, details, constraints, units) with "target acquisition".
            cardVisible(key) {
                if (key === 'spec') return this.spectrograph;
                if (key === 'target' || key === 'constraints' || key === '_details') return this.targetAcquisition;
                return true;
            },

            isValid() {
                return this.isFormValid();
            },

            async submitPlan() {
                if (!this.isValid()) return;
                try {
                    const { filter_options, ...rest } = this.plan;
                    const payload = { ...rest };
                    // Emit only the chosen sections. Without target acquisition: no target and
                    // no units. Without the spectrograph: no spec.
                    if (!this.targetAcquisition) {
                        delete payload.target;
                        payload.requested_units = [];
                    }
                    if (!this.spectrograph) delete payload.spec;
                    const result = await ControlApi('/plans/submit', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    });
                    if (result === null) {
                        this.error = 'Submission failed — check browser console for details.';
                        return;
                    }
                    // Land on the tab the plan went to (manual plans -> Manual, else Submitted).
                    const tab = this.plan && this.plan.execution === 'manual' ? 'manual' : 'submitted';
                    window.location.href = ((window.__PLAN_NEW_INIT || {}).plansUrl || '/plans/') + '#' + tab;
                } catch (e) {
                    this.error = 'Submission failed: ' + e;
                }
            },
        };
    };
})();
