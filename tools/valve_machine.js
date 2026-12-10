// Interpreter of valve_state.schematex.
//
// It runs the state machine for one PLC cycle and gives the expected outputs.
// Used by check_state.js and gen_tester.js. The state machine file may only use
// the syntax described in its header. The signals of the header are computed
// here from the inputs of the case (see signals()).

// the root of the repository, which holds the state machine and SCL files
const root = new URL('../', import.meta.url);

export const STATES = {
    UNKNOWN: 0, STOPED: 1, CLOSED: 2, OPENED: 4,
    STOPPING: 8, CLOSING: 16, OPENING: 32, POSITIONING: 64,
};
export const MOVING_STATES = [STATES.STOPPING, STATES.CLOSING, STATES.OPENING, STATES.POSITIONING];

export const read = name => Deno.readTextFileSync(new URL(name, root));
export const state_name = code => Object.keys(STATES).find(k => STATES[k] === code);

// ---- the cases ----
//
// A case is a state and the values at the start of a cycle. The values are
// taken from a few classes, so that every signal of the header and every
// transition is reached, without a full product of all values.
//
// Fixed parameters of every case: VP_SP 50.0, FT_zone 0.5, and the defaults of
// zero_raw 0, span_raw 27648, overflow_SP 28000, underflow_SP -500.
export const VP_SP = 50.0;
export const FT_ZONE = 0.5;
const SPAN_RAW = 27648;

// Position classes: the raw value of AI. -32768 is invalid (no measurement).
export const VP_RAWS = [-32768, 0, 8294, 13824, 19354, 27648]; // invalid, 0, 30, 50, 70, 100 %
// Each limit switch: [wired, signal]. An unwired switch gives no signal.
export const SIDES = [[true, false], [true, true], [false, false]];
// [remote, error]
export const MODES = [[true, false], [false, false], [true, true]];
// Commands of a case: bit k is COMMANDS[k]. 0 is none.
export const COMMAND_SETS = [0, 1, 2, 4, 8, 15, 6, 12];
// Timers at the start of the cycle: [signal_over, overtime]. Only in moving states.
export const TIMERS = [[false, false], [true, false], [true, true]];
// last_VP minus VP. Only in moving states.
export const LAST_DELTAS = [0, -2, 2];

// The dimensions of the cases of a state, the last one varies fastest. In a
// moving state, a case with a command runs without timers and with
// last_VP = VP: the command wins in any case. The cases without a command run
// with every timer and last_VP.
export function dimensions(code) {
    const moving = MOVING_STATES.includes(code);
    const event = moving ? COMMAND_SETS.length - 1 + TIMERS.length * LAST_DELTAS.length : COMMAND_SETS.length;
    const flag = code === STATES.POSITIONING || code === STATES.STOPPING ? 2 : 1;
    return [SIDES.length, SIDES.length, MODES.length, VP_RAWS.length, flag, event];
}
export const case_count = code => dimensions(code).reduce((a, b) => a * b, 1);

// Values of the case k of state code. The PLC test decodes k the same way.
// Values that do not matter much are spread over the cases with k modulo small
// primes: the retained control_action and result, and dir_open and stop_by_cmd
// where they are not a dimension.
export function make_case(code, k) {
    const dims = dimensions(code);
    const index = [];
    let rest = k;
    for (let d = dims.length - 1; d >= 0; d--) {
        index[d] = rest % dims[d];
        rest = Math.floor(rest / dims[d]);
    }
    const [cp_i, op_i, mode_i, vp_i, flag_i, event_i] = index;
    const moving = MOVING_STATES.includes(code);
    let commands = 0, timers = TIMERS[0], delta = 0;
    if (!moving) commands = COMMAND_SETS[event_i];
    else if (event_i < COMMAND_SETS.length - 1) commands = COMMAND_SETS[event_i + 1];
    else {
        const e = event_i - (COMMAND_SETS.length - 1);
        timers = TIMERS[Math.floor(e / LAST_DELTAS.length)];
        delta = LAST_DELTAS[e % LAST_DELTAS.length];
    }
    const input = {
        state: code, k,
        CP_wired: SIDES[cp_i][0], CP: SIDES[cp_i][1],
        OP_wired: SIDES[op_i][0], OP: SIDES[op_i][1],
        remote: MODES[mode_i][0], error: MODES[mode_i][1],
        VP_raw: VP_RAWS[vp_i],
        signal_over: timers[0], overtime: timers[1],
        dir_open: code === STATES.POSITIONING ? flag_i === 1 : k % 11 % 2 === 1,
        stop_by_cmd: code === STATES.STOPPING ? flag_i === 1 : k % 13 % 2 === 1,
        control_action: k % 7 % 2 === 1,
        action_success: k % 5 % 2 === 1,
    };
    input.action_error = !input.action_success;
    COMMANDS.forEach((c, b) => input[c] = !!(commands >> b & 1));
    // last_VP, as REAL: the position of the case plus delta
    input.last_VP = Math.fround(position(input.VP_raw) + delta);
    return input;
}

export function* cases() {
    for (const code of Object.values(STATES)) for (let k = 0; k < case_count(code); k++) yield make_case(code, k);
}

// The position of a raw value, as Valve_Proc computes it, or -100.0 if invalid.
export const vp_ok = raw => raw < 28000 && raw > -500;
export const position = raw => vp_ok(raw) ? Math.fround(Math.fround(raw * 100.0) / SPAN_RAW) : -100.0;

// ---- the state machine file ----

const MACHINE_FILE = 'valve_state.schematex';

// Returns { transitions, actions, choices } by state name.
export function parse_machine() {
    const transitions = {}, actions = {}, choices = new Set();
    let depth = 0, current = null;
    for (const raw of read(MACHINE_FILE).split('\n')) {
        const line = raw.replace(/%%.*/, '').trim();
        let m;
        if ((m = line.match(/^state (\w+) <<choice>>$/))) {
            choices.add(m[1]);
        } else if ((m = line.match(/^state (\w+) \{$/))) {
            depth++;
            current = depth > 1 ? m[1] : null;
            if (current) actions[current] = { entry: [], do: [] };
        } else if (line === '}') {
            depth--;
            current = null;
        } else if ((m = line.match(/^(entry|do) \/ (.*)$/))) {
            actions[current][m[1]].push(...m[2].split(',').map(s => s.trim()));
        } else if ((m = line.match(/^(\w+) --> (\w+) : ([^[/]*)(?:\[([^\]]*)\])?\s*(?:\/ (.*))?$/))) {
            const events = m[3].trim();
            (transitions[m[1]] ??= []).push({
                to: m[2],
                events: events ? events.split(',').map(s => s.trim()) : [],
                guard: m[4] ? m[4].split('&').map(s => s.trim()) : [],
                actions: m[5] ? m[5].split(',').map(s => s.trim()) : [],
                line,
            });
        } else if (line.includes('-->') && !line.startsWith('[*]')) {
            throw Error(`cannot parse ${MACHINE_FILE}: ${line}`);
        }
    }
    return { transitions, actions, choices };
}

// The Events lines of the file: { names, steps }. names is the command inputs
// in the order of priority; a step is { discard, cond } or { keep_first: true }.
function parse_events() {
    let names = null;
    const steps = [];
    for (const raw of read(MACHINE_FILE).split('\n')) {
        let m;
        if ((m = raw.match(/^%%\s+events (\w+(?:, \w+)*)$/))) {
            if (names) throw Error(`${MACHINE_FILE}: more than one events line`);
            names = m[1].split(', ');
        } else if ((m = raw.match(/^%%\s+discard (\w+) \[([^\]]+)\]$/))) {
            steps.push({ discard: m[1], cond: m[2] });
        } else if (/^%%\s+keep first$/.test(raw)) {
            steps.push({ keep_first: true });
        }
    }
    if (!names) throw Error(`${MACHINE_FILE}: no events line`);
    for (const step of steps) {
        if (step.discard && step.discard !== 'all' && !names.includes(step.discard)) {
            throw Error(`${MACHINE_FILE}: discard of an unknown event ${step.discard}`);
        }
    }
    return { names, steps };
}
const EVENTS = parse_events();
// the command inputs, in the order of priority
export const COMMANDS = EVENTS.names;

// The signals of the header of valve_state.schematex.
function signals(input, data) {
    const s = { ...input, ...data };
    s.VP_ok = vp_ok(input.VP_raw);
    s.VP = position(input.VP_raw);
    s.at_open = input.OP_wired ? input.OP : s.VP_ok && s.VP >= 100.0 - FT_ZONE;
    s.at_close = input.CP_wired ? input.CP : s.VP_ok && s.VP <= 0.0 + FT_ZONE;
    s.open_known = input.OP_wired || s.VP_ok;
    s.close_known = input.CP_wired || s.VP_ok;
    s.fully_open = s.at_open && !s.at_close;
    s.fully_closed = s.at_close && !s.at_open;
    s.middle = s.open_known && s.close_known && !s.at_open && !s.at_close;
    s.lost = !s.fully_open && !s.fully_closed && !s.middle;
    s.fault = input.error || (input.CP && input.OP);
    s.blocked = !input.remote || s.fault;
    s.in_zone = s.VP_ok && s.VP >= VP_SP - FT_ZONE && s.VP <= VP_SP + FT_ZONE;
    s.passed = data.dir_open ? s.VP > VP_SP + FT_ZONE : s.VP < VP_SP - FT_ZONE;
    s.stalled = s.VP_ok && (data.dir_open ? s.VP < data.last_VP + FT_ZONE : s.VP > data.last_VP - FT_ZONE);
    s.moved = s.VP >= data.last_VP + FT_ZONE || s.VP <= data.last_VP - FT_ZONE;
    // timers only run in a moving state
    const moving = MOVING_STATES.includes(input.state);
    s.signal_over = moving && input.signal_over;
    s.overtime = moving && input.overtime;
    // the command events, filtered as the Events lines of the file say
    for (const c of EVENTS.names) s[c] = !!input[c];
    for (const step of EVENTS.steps) {
        if (step.keep_first) {
            const first = EVENTS.names.find(c => s[c]);
            for (const c of EVENTS.names) s[c] = c === first;
        } else if (condition(step.cond, s)) {
            for (const c of step.discard === 'all' ? EVENTS.names : [step.discard]) s[c] = false;
        }
    }
    return s;
}

// The value of a condition: terms joined by & within | alternatives, each term
// a signal, ! for not. No parentheses.
function condition(expr, s) {
    return expr.split('|').some(alt => alt.split('&').every(t => {
        t = t.trim();
        const key = t.replace('!', '');
        if (!(key in s)) throw Error('undefined signal ' + key);
        return t.startsWith('!') ? !s[key] : s[key];
    }));
}

// Runs one action on data, with the signals s.
function act(action, data, s) {
    const set = (name, value) => { data[name] = value; s[name] = value; };
    switch (action) {
        case 'restart_timer': data.restart = true; set('last_VP', s.VP); return;
        case 'clear_result': set('action_success', false); set('action_error', false); return;
        case 'success': set('action_success', true); set('action_error', false); return;
        case 'fail': set('action_success', false); set('action_error', true); return;
        case 'judge_stop':
            if (!s.VP_ok || s.blocked) return;
            if (s.moved) act('fail', data, s);
            else if (s.stop_by_cmd) act('success', data, s);
            return;
    }
    const m = action.match(/^(\w+) := (.+)$/);
    if (!m) throw Error('unknown action ' + action);
    const [, name, expr] = m;
    let value;
    if (expr === 'TRUE') value = true;
    else if (expr === 'FALSE') value = false;
    else if (expr === 'VP < VP_SP') value = s.VP < VP_SP;
    else if (/^!?\w+( & !?\w+)*$/.test(expr)) {
        const terms = expr.split(' & ').map(t => t.startsWith('!') ? !s[t.slice(1)] : s[t]);
        if (terms.includes(undefined)) throw Error('undefined value ' + expr);
        value = terms.every(Boolean);
    } else throw Error('unknown expression ' + expr);
    if (value === undefined) throw Error('undefined value ' + expr);
    set(name, value);
}

// One PLC cycle. Adds the transitions taken to the set taken, if given.
// Returns the values after the cycle; restart tells whether the timers are
// restarted.
export function run_machine(machine, input, taken) {
    const data = {
        state: input.state, dir_open: input.dir_open, stop_by_cmd: input.stop_by_cmd, last_VP: input.last_VP,
        control_action: input.control_action, action_success: input.action_success, action_error: input.action_error,
        restart: false,
    };
    const s = signals(input, data);
    // rule 6: while blocked the result is cleared before the transitions
    if (s.blocked) {
        data.action_success = s.action_success = false;
        data.action_error = s.action_error = false;
    }
    const value = term => {
        const key = term.replace('!', '');
        if (!(key in s)) throw Error('undefined signal ' + key);
        return term.startsWith('!') ? !s[key] : s[key];
    };
    const find = name => (machine.transitions[name] ?? []).find(t =>
        (t.events.length === 0 || t.events.some(value)) && t.guard.every(value));
    let name = state_name(input.state);
    let t = find(name);
    if (t) {
        taken?.add(t);
        for (const a of t.actions) act(a, data, s);
        name = t.to;
        if (machine.choices.has(name)) {
            t = find(name);
            if (!t) throw Error('no way out of ' + name);
            taken?.add(t);
            for (const a of t.actions) act(a, data, s);
            name = t.to;
        }
        for (const a of machine.actions[name].entry) act(a, data, s);
    }
    for (const a of machine.actions[name].do) act(a, data, s);
    data.state = STATES[name];
    // rule 6: no transition sets the result while blocked
    if (s.blocked && (data.action_success || data.action_error)) throw Error('rule 6 broken in ' + name);
    // outputs that follow from the state and the signals
    data.action = MOVING_STATES.includes(data.state);
    data.valve_error = s.fault;
    data.VP_error = !s.VP_ok;
    data.VP = s.VP;
    data.fully_open = s.fully_open;
    data.fully_closed = s.fully_closed;
    data.middle = s.middle;
    return data;
}
