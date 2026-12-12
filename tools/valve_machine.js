// Interpreter of valve_state.schematex.
//
// It runs the state machine for one PLC cycle and gives the expected outputs.
// Used by check_state.js and gen_tester.js. The state machine file may only use
// the syntax described in its header. The Prologue and the Epilogue are read
// from the header and run in their order; the other names of the header are
// computed here from the inputs of the case (see run_machine()).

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

// The assignments of a section (Prologue or Epilogue) of the header of the
// file, in their order: [{ name, expr }]. The section ends at the next section
// title.
function parse_section(title) {
    const list = [];
    let inside = false;
    for (const raw of read(MACHINE_FILE).split('\n')) {
        if (/^%% \S/.test(raw)) inside = raw === `%% ${title}`;
        const m = inside && raw.match(/^%%\s+(\w+) := (.+)$/);
        if (m) list.push({ name: m[1], expr: m[2].trim() });
    }
    if (!list.length) throw Error(`${MACHINE_FILE}: no assignments in ${title}`);
    return list;
}
const PROLOGUE = parse_section('Prologue');
const EPILOGUE = parse_section('Epilogue');

// the command inputs, in the order of priority
export const COMMANDS = ['stop_CMD', 'open_CMD', 'close_CMD', 'position_CMD'];

// The value of an expression of the file (see Syntax in its header) with the
// values v. It is translated to JavaScript, whose operators bind like the ones
// of the file: ! before comparisons only on a name or in parentheses.
const compiled = {};
function evaluate(expr, v) {
    compiled[expr] ??= new Function('$', 'return ' + expr
        .replace(/&/g, '&&').replace(/\|/g, '||')
        .replace(/\b[A-Za-z_]\w*\b/g, n => n === 'TRUE' ? 'true' : n === 'FALSE' ? 'false' : `$('${n}')`));
    return compiled[expr](name => {
        if (v[name] === undefined) throw Error(`undefined name ${name} in ${expr}`);
        return v[name];
    });
}

// Runs one action on v.
function act(action, v) {
    switch (action) {
        case 'restart_timer': v.restart = true; v.last_VP = v.VP; return;
        case 'clear_result': v.action_success = false; v.action_error = false; return;
        case 'success': v.action_success = true; v.action_error = false; return;
        case 'fail': v.action_success = false; v.action_error = true; return;
        case 'judge_stop':
            if (!v.VP_ok || v.blocked) return;
            if (v.moved) act('fail', v);
            else if (v.stop_by_cmd) act('success', v);
            return;
    }
    const m = action.match(/^(\w+) := (.+)$/);
    if (!m) throw Error('unknown action ' + action);
    v[m[1]] = evaluate(m[2], v);
}

// One PLC cycle. Adds the transitions taken to the set taken, if given.
// Returns the values after the cycle; restart tells whether the timers are
// restarted.
export function run_machine(machine, input, taken) {
    const moving = MOVING_STATES.includes(input.state);
    const v = { ...input, VP_SP, FT_zone: FT_ZONE, restart: false };
    // the other names of the header
    v.VP_ok = vp_ok(input.VP_raw);
    v.VP = position(input.VP_raw);
    // timers only run in a moving state
    v.signal_over = moving && input.signal_over;
    v.overtime = moving && input.overtime;
    for (const { name, expr } of PROLOGUE) v[name] = evaluate(expr, v);
    // the Prologue leaves at most one command, so command transitions exclude each other
    if (COMMANDS.filter(c => v[c]).length > 1) throw Error('more than one command after the Prologue');
    const value = term => evaluate(term, v);
    const find = name => (machine.transitions[name] ?? []).find(t =>
        (t.events.length === 0 || t.events.some(value)) && t.guard.every(value));
    let name = state_name(input.state);
    let t = find(name);
    if (t) {
        taken?.add(t);
        for (const a of t.actions) act(a, v);
        name = t.to;
        if (machine.choices.has(name)) {
            t = find(name);
            if (!t) throw Error('no way out of ' + name);
            taken?.add(t);
            for (const a of t.actions) act(a, v);
            name = t.to;
        }
        for (const a of machine.actions[name].entry) act(a, v);
    }
    for (const a of machine.actions[name].do) act(a, v);
    v.state = STATES[name];
    // rule 5: no transition sets the result while blocked
    if (v.blocked && (v.action_success || v.action_error)) throw Error('rule 5 broken in ' + name);
    for (const { name, expr } of EPILOGUE) v[name] = evaluate(expr, v);
    // outputs that follow from the state and the signals
    v.action = MOVING_STATES.includes(v.state);
    v.valve_error = v.fault;
    v.VP_error = !v.VP_ok;
    return v;
}
