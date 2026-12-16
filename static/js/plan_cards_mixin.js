/**
 * planCardsMixin()
 *
 * Shared card-building and field-reading logic used by both planNewPage (editable)
 * and planViewCards (readonly).  Spread this into an Alpine component object.
 *
 * The consuming component must supply:
 *   this.plan         — the plan data object
 *   this.openCards    — { cardKey: bool }  (can be pre-initialised to {})
 *
 * The consuming component may override:
 *   isEditable(field)               — default: true
 *   fieldBorderClass(cardKey, field)— default: ''
 *   fieldError(cardKey, field)      — default: null
 *   cardBorderClass(key)            — default: ''
 *   cardSummaryItems(card)          — default: generic summary
 *   setFieldValue(...)              — default: no-op
 *   openDatePicker(...)             — default: no-op
 *   setModeValue(...)               — default: no-op
 */
// The exposure series replaces these scalar spec fields in the form: they are derived
// server-side (plans/highspec_exposure_series_design.md), and `calibration` (lamp+filter)
// now lives per series. The series editor is their authoring surface.
const SERIES_REPLACES_SPEC_FIELDS = new Set([
    'requested_exposure_duration', 'requested_number_of_exposures', 'max_exposure_duration',
]);
const SERIES_DISPERSERS = ['Ca', 'Mg', 'Halpha'];  // real gratings; "Empty" is the "— choose —" placeholder

function planCardsMixin() {
    return {
        cards: [],
        openCards: {},

        _buildCards(meta) {
            const CARD_ORDER = ['target', '_details', 'spec', 'constraints'];
            const cardMap = {};

            for (const [key, entry] of Object.entries(meta)) {
                if (entry._is_group) {
                    let fields = this._flatFields(entry.fields)
                        .filter(f => !f.hidden)
                        .map(f => f.options_key ? { ...f, options: this[f.options_key] || f.options } : f);
                    // Spec: the exposure-series editor owns count/duration/disperser/calibration.
                    if (key === 'spec')
                        fields = fields.filter(f => !SERIES_REPLACES_SPEC_FIELDS.has(f.name) && f._groupKey !== 'calibration');
                    cardMap[key] = {
                        key,
                        label: entry.label,
                        fields: this._insertSectionDividers(fields),
                        summaryFields: fields.filter(f => f.summary),
                    };
                }
            }
            // Collect top-level scalar fields into a Details card. In the editor, name and
            // execution are rendered in the preamble, so keep them out of Details there.
            const detailsFields = [];
            for (const [key, entry] of Object.entries(meta)) {
                if (!entry._is_group && !entry.hidden) {
                    if (this.seriesEditable && (key === 'name' || key === 'execution')) continue;
                    detailsFields.push({ ...entry, name: key });
                }
            }
            if (detailsFields.length) {
                cardMap['_details'] = {
                    key: '_details',
                    label: 'Details',
                    fields: this._insertSectionDividers(detailsFields),
                    summaryFields: detailsFields.filter(f => f.summary),
                };
            }
            return CARD_ORDER.filter(k => cardMap[k]).map(k => cardMap[k]);
        },

        _flatFields(fieldsObj) {
            const result = [];
            for (const [name, meta] of Object.entries(fieldsObj)) {
                if (meta._is_group) {
                    for (const [subName, subMeta] of Object.entries(meta.fields || {})) {
                        result.push({
                            ...subMeta,
                            name: subName,
                            _groupKey: name,
                            _groupLabel: meta.label,
                            _uniqueName: name + '.' + subName,
                        });
                    }
                } else {
                    result.push({ ...meta, name, _uniqueName: name });
                }
            }
            return result;
        },

        _insertSectionDividers(fields) {
            const result = [];
            let currentSection = null;
            for (const field of fields) {
                const rawSection = field.section || null;
                const sectionKey = (rawSection && typeof rawSection === 'object' ? rawSection.label : rawSection) || field._groupKey || null;
                const sectionLabel = (rawSection && typeof rawSection === 'object' ? rawSection.label : rawSection) || field._groupLabel || sectionKey;
                const sectionTooltip = (rawSection && typeof rawSection === 'object') ? (rawSection.tooltip || null) : null;
                if (sectionKey && sectionKey !== currentSection) {
                    result.push({ _isSectionHeader: true, label: sectionLabel, tooltip: sectionTooltip, name: '__section__' + sectionKey, _uniqueName: '__section__' + sectionKey });
                }
                currentSection = sectionKey;
                result.push(field);
            }
            return result;
        },

        getFieldValue(cardKey, fieldName, groupKey) {
            if (!this.plan) return null;
            const card = this.plan[cardKey];
            if (card && typeof card === 'object') {
                if (groupKey) return (card[groupKey] ?? {})[fieldName] ?? null;
                return card[fieldName] ?? null;
            }
            return this.plan[fieldName] ?? null;
        },

        resolveOptions(field) {
            if (field.options_key && this[field.options_key] && this[field.options_key].length) {
                return this[field.options_key];
            }
            return field.options || [];
        },

        toggleCard(key) {
            this.openCards[key] = !this.openCards[key];
        },

        // Defaults — override in consuming component as needed
        _fmtWhen(when)                  { return when ? when.replace('T', ' ').substring(0, 16) + ' UTC' : '—'; },
        _resolveUser(uid)               {
            const owners = (window.__PLANS_INIT || {}).owners || (window.__PLAN_NEW_INIT || {}).owners || {};
            return owners[uid] || null;
        },
        isEditable(field)               { return true; },

        /**
         * Whether a field must have a value now. `required` is always; `required_with` (a `ui` hint in the
         * model) names a sibling field in the same card that makes it required once it has a value -- the
         * spectrograph's exposure series is required once there is an instrument, and an instrument is not
         * required, since a plan may be an acquisition only.
         */
        isFieldRequired(cardKey, field) {
            if (!field || field._isSectionHeader) return false;
            if (field.required) return true;
            if (field.required_with) {
                const v = this.getFieldValue(cardKey, field.required_with, field._groupKey);
                return v !== null && v !== undefined && v !== '';
            }
            return false;
        },
        cardBorderClass(key)            { return ''; },
        cardVisible(key)                { return true; },  // planNewPage gates target/spec by the preamble checkboxes
        fieldBorderClass(cardKey, field){ return ''; },
        fieldError(cardKey, field)      { return null; },
        setFieldValue()                 {},
        canResolve()                    { return false; },
        openDatePicker()                {},
        setModeValue()                  {},

        // ---- Exposure series (read side; shared by editable + readonly) ----------------
        // The series live at plan.spec.settings.series. Each is independent: `calibration`
        // lights a lamp+filter, else the camera(s) just expose. Highspec has many (one per
        // disperser), deepspec one.
        seriesEditable: false,  // planNewPage sets this true
        specInstrument()  { return this.getFieldValue('spec', 'instrument'); },
        seriesOf()        { return (this.plan && this.plan.spec && this.plan.spec.settings && this.plan.spec.settings.series) || []; },
        dispersers()      { return SERIES_DISPERSERS; },
        isHighspec()      { return this.specInstrument() === 'highspec'; },
        canAddSeries()    { return this.seriesEditable && this.isHighspec(); },
        seriesFilters()   {
            return this.isHighspec()
                ? (this.filter_options || [])
                : ((window.__PLAN_NEW_INIT || {}).qth_filter_options || this.qth_filter_options || []);
        },
        // no-op edit hooks (planNewPage overrides)
        addSeries()        {},
        removeSeries()     {},
        setSeriesField()   {},

        _specSummaryItems() {
            const instr = this.getFieldValue('spec', 'instrument');
            if (!instr) return [{ message: 'Not selected' }];
            const series = this.seriesOf();
            const items = [{ message: instr, bold: true }];
            if (!series.length) {
                items.push({ message: 'no series', plain: true });
            } else {
                if (instr === 'highspec')
                    items.push({ message: series.map(s => (s.disperser && s.disperser !== 'Empty') ? s.disperser : '—').join('+'), plain: true });
                const total = series.reduce((a, s) => a + (Number(s.number_of_exposures) || 0) * (Number(s.exposure_duration) || 0), 0);
                let line = `${series.length} series · ${total}s`;
                if (series.some(s => s.calibration)) line += ' · calibration';
                items.push({ message: line, plain: true });
            }
            return items.map((item, i) => i < items.length - 1 && item.message ? { ...item, message: item.message + ',' } : item);
        },

        cardSummaryItems(card) {
            const key = card.key;

            if (key === 'target') {
                const ra = this.getFieldValue('target', 'ra_hours');
                const dec = this.getFieldValue('target', 'dec_degrees');
                if (ra == null || dec == null) return [{ message: 'Not set' }];
                return card.summaryFields.map(sf => ({
                    label: sf.label,
                    value: this.getFieldValue(key, sf.name, sf._groupKey),
                    unit: sf.unit,
                }));
            }

            if (key === 'spec') return this._specSummaryItems();

            return card.summaryFields.map(sf => ({
                label: sf.label,
                value: this.getFieldValue(key, sf.name, sf._groupKey),
                unit: sf.unit,
            }));
        },
    };
}
