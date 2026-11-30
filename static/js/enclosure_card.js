/**
 * Keeps the enclosure frames on the units page current, and plays simulated roof sequences on them.
 *
 * The page rebuilds itself every 30 seconds, but a roof moves in about 15, so this asks the page's own
 * `units:enclosure_states` JSON for the enclosures' state every few seconds and sets the frames'
 * data-attributes and texts. The CSS does the drawing. If the answer cannot be had, every frame becomes
 * UNKNOWN: a frame that kept showing its last state would be a stale "closed".
 *
 * A simulated sequence shows the roof opening or closing over 15 seconds: the roof is `moving` with an
 * openness (--roof-open, 0..1) that grows or shrinks, the CSS shows the sky through an opening that widens
 * from the east edge with it, and it ends `open` or `closed`. There are two ways to start one, and both are only a picture, drawn here: nothing
 * is sent to the enclosure.
 *   - the "Simulate opening / closing" button on each enclosure's card. The simulation then holds its final
 *     state, so the next press runs the other way, until "End simulation" returns the card to the real one.
 *   - ?fake_sequence=open|close in the page's URL (see units/enclosures.py).
 * A simulation is always marked with a red SIMULATED chip. Its clock is kept in this script, so the page's own
 * refresh, which replaces the frames, does not restart it; the frames are redrawn a few times a second.
 */
(function () {
    const POLL_MS = 5000;
    const TICK_MS = 250;
    const SEQUENCE_SECONDS = 15;
    const SIMULATED = 'SIMULATED, not real';
    const UNKNOWN = {
        roof: { state: 'unknown', label: 'Unknown' },
        walls: { north: { state: 'unknown', label: 'Unknown' }, east: { state: 'unknown', label: 'Unknown' } },
        flags: [],
        error: 'the enclosure state could not be fetched',
    };

    const latest = {};     // enclosure name -> the last answer (or UNKNOWN), drawn again on every tick
    const fromUrl = {};    // enclosure name -> { kind, duration, t0 }: a sequence the page's URL asked for
    const fromButton = {}; // enclosure name -> { kind, duration, t0 }: one the button started; it holds its end state

    function setText(el, text) {
        if (el && el.textContent !== text) el.textContent = text;
    }

    /** How long a sequence runs: 15 seconds, or ?fake_duration=<seconds> (5 to 900) to make it shorter or longer. */
    function durationSeconds() {
        const asked = parseFloat(new URLSearchParams(window.location.search).get('fake_duration'));
        return isFinite(asked) ? Math.min(Math.max(asked, 5), 900) : SEQUENCE_SECONDS;
    }

    /** The URL's sequence for this frame, started now if it is new, or null. */
    function urlSequenceOf(name, descriptor) {
        if (!descriptor || !descriptor.kind) {
            delete fromUrl[name];
            return null;
        }
        const current = fromUrl[name];
        if (!current || current.kind !== descriptor.kind || current.duration !== descriptor.duration) {
            fromUrl[name] = { kind: descriptor.kind, duration: descriptor.duration, t0: Date.now() };
        }
        return fromUrl[name];
    }

    /** Where a sequence is now: how much of it has run, how open the roof is, and how to say it. */
    function frameOf(seq) {
        const done = Math.min((Date.now() - seq.t0) / 1000 / seq.duration, 1);
        const opening = seq.kind === 'open';
        if (done >= 1) {
            return opening
                ? { state: 'open', label: 'Open', openness: null, done: 1 }
                : { state: 'closed', label: 'Closed', openness: null, done: 1 };
        }
        return {
            state: 'moving',
            label: (opening ? 'Opening ' : 'Closing ') + Math.round(done * 100) + '%',
            openness: opening ? done : 1 - done,
            done: done,
        };
    }

    /** What the card's buttons say and can do: { label, disabled, title, ending }. */
    function buttonsOf(name, st, seq) {
        const held = fromButton[name];
        if (held) {
            const running = frameOf(held).done < 1;
            return {
                label: running ? 'Simulating…' : (held.kind === 'open' ? 'Simulate closing' : 'Simulate opening'),
                disabled: running,
                title: 'Show the roof ' + (held.kind === 'open' ? 'closing' : 'opening') + ' on this page. Nothing is sent to the enclosure.',
                ending: true,
            };
        }
        if (seq) {
            return { label: 'Simulating…', disabled: true, title: 'A simulation from the page address is running.', ending: false };
        }
        const real = st.roof.state;
        if (real === 'closed' || real === 'not_yet') {
            return { label: 'Simulate opening', disabled: false, title: 'Show the roof opening on this page. Nothing is sent to the enclosure.', ending: false };
        }
        if (real === 'open') {
            return { label: 'Simulate closing', disabled: false, title: 'Show the roof closing on this page. Nothing is sent to the enclosure.', ending: false };
        }
        return { label: 'Simulate open/close', disabled: true, title: 'Not while the roof is ' + st.roof.label.toLowerCase() + '.', ending: false };
    }

    function apply(body, st) {
        const name = body.dataset.enclosure;
        const card = body.closest('.card');
        let roof = st.roof;
        let openness = null;

        const descriptor = st.sequence
            ? { kind: st.sequence.kind, duration: st.sequence.duration_s }
            : body.dataset.sequence
                ? { kind: body.dataset.sequence, duration: parseFloat(body.dataset.sequenceDuration) }
                : null;
        const urlSeq = urlSequenceOf(name, descriptor);
        const seq = fromButton[name] || urlSeq;
        if (seq) {
            const frame = frameOf(seq);
            roof = { state: frame.state, label: frame.label };
            openness = frame.openness;
        }

        body.dataset.roof = roof.state;
        if (openness === null) {
            delete body.dataset.position;
            body.style.removeProperty('--roof-open');
        } else {
            body.dataset.position = openness.toFixed(2);
            body.style.setProperty('--roof-open', openness.toFixed(3));
        }
        body.title = st.error || '';

        const chip = card && card.querySelector('.enclosure-roof-chip');
        if (chip) {
            chip.dataset.state = roof.state;
            setText(chip, 'Roof: ' + roof.label);
        }

        for (const wall of ['north', 'east']) {
            const strip = body.querySelector('.enclosure-wall[data-wall="' + wall + '"]');
            if (strip) {
                strip.dataset.state = st.walls[wall].state;
                setText(strip, wall + ' wall · ' + st.walls[wall].label);
            }
        }

        const flagTexts = st.flags.slice();
        if (fromButton[name] && !flagTexts.some(function (f) { return f.indexOf('SIMULATED') === 0; })) {
            flagTexts.push(SIMULATED);
        }
        const flags = card && card.querySelector('.enclosure-flags');
        if (flags && flags.dataset.shown !== flagTexts.join('|')) {
            flags.dataset.shown = flagTexts.join('|');
            flags.replaceChildren(...flagTexts.map(function (text) {
                const span = document.createElement('span');
                span.className = 'enclosure-flag' + (text.indexOf('SIMULATED') === 0 ? ' enclosure-flag-sim' : '');
                span.textContent = text;
                return span;
            }));
        }

        const toggle = card && card.querySelector('[data-sim-toggle]');
        const end = card && card.querySelector('[data-sim-end]');
        const buttons = buttonsOf(name, st, seq);
        if (toggle) {
            setText(toggle, buttons.label);
            toggle.disabled = buttons.disabled;
            toggle.title = buttons.title;
        }
        if (end) end.hidden = !buttons.ending;
    }

    function frames() {
        return document.querySelectorAll('.enclosure-body[data-enclosure]');
    }

    /** Draws every frame from the last answer. Frames the page has just rebuilt get their live state back here. */
    function draw() {
        frames().forEach(function (body) {
            const st = latest[body.dataset.enclosure];
            if (st) apply(body, st);
        });
    }

    async function poll() {
        if (document.hidden) return;
        const root = document.querySelector('[data-enclosure-state-url]');
        if (!root) return;
        let data = null;
        try {
            const response = await fetch(root.dataset.enclosureStateUrl, {
                headers: { 'X-Requested-With': 'XMLHttpRequest' },
                credentials: 'same-origin',
            });
            if (response.ok) data = await response.json();
        } catch (e) {
            data = null;
        }
        frames().forEach(function (body) {
            latest[body.dataset.enclosure] = (data && data[body.dataset.enclosure]) || UNKNOWN;
        });
        draw();
    }

    // The buttons live in the card headers, which the page rebuilds, so they are handled from the document.
    document.addEventListener('click', function (event) {
        const toggle = event.target.closest('[data-sim-toggle]');
        const end = event.target.closest('[data-sim-end]');
        const target = toggle || end;
        if (!target) return;
        const card = target.closest('.card');
        const body = card && card.querySelector('.enclosure-body[data-enclosure]');
        if (!body) return;
        const name = body.dataset.enclosure;

        if (end) {
            delete fromButton[name];
        } else {
            const held = fromButton[name];
            const real = latest[name] && latest[name].roof.state;
            let kind = null;
            if (held) {
                if (frameOf(held).done < 1) return; // one is running: let it finish, or end it
                kind = held.kind === 'open' ? 'close' : 'open';
            } else if (real === 'closed' || real === 'not_yet') {
                kind = 'open';
            } else if (real === 'open') {
                kind = 'close';
            }
            if (!kind) return;
            fromButton[name] = { kind: kind, duration: durationSeconds(), t0: Date.now() };
        }
        draw();
    });

    setInterval(poll, POLL_MS);
    setInterval(draw, TICK_MS);
    poll(); // at once: a sequence's clock starts with the page, and every frame is current from the first moment
})();
