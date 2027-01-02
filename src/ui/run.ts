// Runs the commander in its own window: pi works as a child without a screen (`--mode rpc`), and this program draws.

import { spawn } from "node:child_process";
import { constants, homedir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { type Terminal, formatProgramResume, formatProgramResumeClear, takeProgramResumeToken } from "@earendil-works/pi-tui";
import { findBridge } from "../antigravity.ts";
import { conversationsOf, folderOf } from "../conversation.ts";
import { BRING_BACK, NEWEST_PI, STOP_ALL, STOP_RUN } from "../launch.ts";
import { AskFile, type Change, type Move, type OpenRenewal } from "../phone.ts";
import { installedPlugins, pluginsFor } from "../plugins.ts";
import { answersText } from "../questions.ts";
import { crashed } from "../resume.ts";
import { choosePreset, chosenPreset, presetFile } from "../preset.ts";
import { type Choice, isModelName, readSettings, settingsFile, writeSettings } from "../roles.ts";
import { alwaysShown, onlyOnce } from "../ask.ts";
import { Once, agreesAt, isAlone } from "../unattended.ts";
import { VERSION, isNewer } from "../version.ts";
import { ExchangeReader } from "./exchange.ts";
import { worksIn } from "./links.ts";
import { LARGEST_PICTURE, MOST_PICTURES, type Picture, picturesIn } from "./pictures.ts";
import { Screen } from "./screen.ts";
import type { Renewal } from "./settings.ts";
import { StatusReporter } from "./status.ts";
import { type PiRecord, type Question, Talk, clean, oneLine } from "./talk.ts";
import { shareStore } from "./view.ts";

/** How long pi gets to end by itself before it is ended, in milliseconds. */
const END_WITHIN = 5000;

/** How much of what pi writes beside its records is kept, to say why it ended. */
const KEPT = 2000;

/** The least time between two questions on the network for a newer version, in milliseconds (asked, 2026-12-27). */
const ASK_AFTER = 10 * 60_000;

/** How long a look for a newer version waits after the user came back, in milliseconds, so that nothing moves below that very click. */
const LOOK_DELAY = 500;

/** The time between two looks after what the phone left behind, in milliseconds. */
const TIDY_EVERY = 5000;

/** The time between two looks at what the commander and its agents said to each other, in milliseconds. */
const READ_EVERY = 1000;

/** The time between two looks for an answer from the phone while one can come, in milliseconds. */
const REPLY_EVERY = 250;

/**
 * How long pi has to stay at rest after an answer until no turn is expected of it any more, in milliseconds. Our extension tells the model
 * at once, or right after the run that is under way; what has to go first is looked at every second.
 */
const TURN_WITHIN = 5000;

/** What lets the commander come back as it was, after its terminal restarted or as a newer version. */
export interface Resume {
  /** The command that starts this commander again. */
  argv: string[];
  /** Keeps the session file of the conversation that runs now. */
  remember(session: string): void;
  /** The folder with the conversations of the space. */
  conversations: string;
  /** What the user had typed when this version took over from the one before. */
  draft?: string;
  /** Names the installed version when it is newer than this one. */
  newer(): string | undefined;
  /** Asks on the network for a version that is newer than this one and the installed one. */
  published(): Promise<string | undefined>;
  /** Installs the newest published version; gives what went wrong. */
  install(): Promise<string | undefined>;
  /** Finds out whether that version would start; gives what stands against it. */
  tryNewer(): Promise<string | undefined>;
  /** Has the installed version take over once this window is closed. It gets what the user typed and did not send. */
  renew(draft: string): void;
  /**
   * Given when pi was started with extensions of the user: has the commander start once more without them after this window is closed,
   * because pi ended before it said anything. Gets what pi said about it, and what the user typed.
   */
  without?(why: string, draft: string): void;
  /** Told once, when pi has answered for the first time: this version works. */
  works?(): void;
  /** Told when pi ended by itself with an error before it answered anything, and no start without the user's extensions follows. */
  unstarted?(): void;
  /**
   * Has the commander start once more after this window is closed, because pi had answered and then ended with an error. Gets what is known
   * about it, and what the user typed. When the commander stays closed, it says so and why.
   */
  crashed?(why: string, draft: string): void;
  /** Why the pi before this one ended, when it crashed. */
  crash?: string;
  /** Why the extensions of the user were left out this time. */
  failure?: string;
  /** The version of pi, when it is newer than the tested ones and the user was not told yet. */
  untested?: string;
}

/**
 * Splits a stream of JSON lines. Only the line feed ends a line: the separators of Unicode are valid inside JSON texts.
 *
 * @param take - called with each record
 * @returns the function to call with each piece of the stream
 */
// TEST:ui.test.ts[records]
export function records(take: (record: PiRecord) => void): (piece: Buffer) => void {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  return (piece) => {
    const lines = (rest + decoder.write(piece)).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      let record: PiRecord;
      try {
        record = JSON.parse(line);
      } catch {
        // Something else wrote into the stream; it is no record.
        continue;
      }
      take(record);
    }
  };
}

/** A text of the user on its way to pi. */
interface Said {
  text: string;
  /** The pictures that the user named in it. */
  pictures: Picture[];
}

/** Which pictures can go with a text. */
const PICTURE_LIMITS = `A text can take ${MOST_PICTURES} pictures along: PNG, JPEG, GIF or WebP, each up to ${LARGEST_PICTURE / 1_000_000} MB.`;

/**
 * Turns what the user typed into what is sent to pi. A text that begins with a slash would run a command there.
 *
 * @param text - what the user typed
 * @returns the text for pi
 */
// TEST:ui.test.ts[asText]
export function asText(text: string): string {
  return text.startsWith("/") ? ` ${text}` : text;
}

/**
 * Runs pi and the window until one of them ends.
 *
 * @param program - the path of pi
 * @param args - its arguments
 * @param env - variables to add to the environment
 * @param terminal - where to draw, when it is not the terminal of this process
 * @param resume - given when the commander is to come back after a restart of the terminal
 * @param tasks - the folder with the tasks of the space, to show its agents
 * @param phone - where the open question is written for the phone and its answers are taken in, and the token of the claim; without it no
 *   phone is told
 * @returns the exit status
 */
// TEST:ui.test.ts[window, agents, phone, reply]
export function runUi(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  terminal?: Terminal,
  resume?: Resume,
  tasks?: string,
  phone?: { folder: string; token: string },
): Promise<number> {
  return new Promise((resolve, reject) => {
    // Taken before pi starts: a program that inherits it could register a command of its own in place of this one.
    const token = resume ? takeProgramResumeToken() : undefined;
    const child = spawn(program, [...args, "--mode", "rpc"], { env: { ...process.env, ...env } });
    const talk = new Talk();
    const askFile = phone && new AskFile(phone.folder, phone.token);
    /** Whether the open question is about to be written. */
    let writing = false;
    /**
     * Writes the open question for the phone once this step is over. Within one step questions come and go that nobody could have
     * answered, as when all are declined. No timer and no key comes in between, so for those the file always holds what the window does.
     */
    const writeAsks = () => {
      if (writing || !askFile) return;
      writing = true;
      queueMicrotask(() => {
        writing = false;
        askFile.show(screen.asks, change().renewal);
      });
    };
    const environment = { ...process.env, ...env };
    const file = settingsFile(environment);
    /** Where the choice of a preset for this space is kept. */
    const preset = tasks === undefined ? undefined : presetFile(tasks);
    /** The folders of the user's extensions that this pi was started with. Ours is the last one. */
    const loaded = args.filter((_arg, at) => args[at - 1] === "-e").slice(0, -1).sort().join("\n");
    /** Whether the user wants others by now. */
    const outdated = () => {
      if (!resume) return false;
      const bridge = readSettings(file).antigravity ? findBridge(environment) : undefined;
      const now = [...(bridge ? [bridge.extension] : []), ...pluginsFor("commander", environment).map(({ folder }) => folder)];
      return now.sort().join("\n") !== loaded;
    };
    /** The model the commander is being moved to, and whether the user is told. */
    let wanted: (Choice & { quiet?: boolean }) | undefined;
    /** The model it was moved to in this window. pi knows only the one it was started with and takes that for every other conversation. */
    let moved: Choice | undefined;
    /** What the user said while the conversation was being shortened. pi would refuse it. */
    const held: Said[] = [];
    /** The last words of pi outside its records. */
    let said = "";
    let ending = false;
    /** Whether the window is gone, also because pi ended by itself. */
    let closed = false;
    /** Whether pi answered anything. One that did not has not even loaded its extensions. */
    let heard = false;

    /** Gives the terminal back. It may be gone already; the claim of the space has to be given back all the same. */
    const close = () => {
      closed = true;
      try {
        screen.stop();
      } catch {
        // Nothing is left to restore.
      }
    };
    const send = (record: PiRecord) => {
      if (child.stdin.writable) child.stdin.write(`${JSON.stringify(record)}\n`);
    };
    /** Tells the terminal which command to run after it restarts; without one, to run none. */
    const tellTerminal = (argv?: string[]) => {
      if (!token) return;
      const sender = { token, pid: process.pid, time: Math.floor(Date.now() / 1000) };
      const report = (argv && formatProgramResume({ argv, cwd: process.cwd() }, sender)) || formatProgramResumeClear(sender);
      if (terminal) terminal.write(report);
      else process.stdout.write(report);
    };
    /** Whether pi has not yet answered the last question for its numbers. */
    let counting = false;
    /** Asks pi for the numbers of the session when they changed, one question at a time: it reads the whole conversation for each. */
    // TEST:ui.test.ts[footer]
    const askNumbers = () => {
      if (counting || !screen.footer.stale) return;
      counting = true;
      screen.footer.stale = false;
      send({ id: "numbers", type: "get_session_stats" });
    };
    /** Asks pi which conversation runs and with which model. */
    const askState = () => send({ id: "state", type: "get_state" });
    /** Says under the logo what runs here. pi works in the folder of a conversation it goes on with, wherever this program started. */
    const describe = (state: PiRecord = {}) => {
      const { model, thinkingLevel: level, sessionFile } = state;
      const cwd = (sessionFile && folderOf(sessionFile)) || process.cwd();
      worksIn(cwd);
      const home = homedir();
      const folder = cwd === home || cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd;
      const mind = model ? [clean(level && level !== "off" ? `${model.id} (${level})` : model.id)] : [];
      talk.about = [`dgrm ${VERSION}`, ...mind, clean(folder)];
    };
    /** The conversation that was remembered last. */
    let remembered: string | undefined;
    /** Keeps the conversation pi named in its answer to {@link askState}. */
    const remember = (session: unknown) => {
      if (typeof session !== "string" || session === remembered) return;
      remembered = session;
      try {
        resume?.remember(session);
      } catch (error) {
        talk.note(`This conversation will not come back by itself: ${clean((error as Error).message)}`, "error");
      }
    };
    const quit = () => {
      if (ending) return;
      ending = true;
      askFile?.remove();
      child.stdin.end();
      setTimeout(() => child.kill(), END_WITHIN).unref();
    };
    /**
     * Whether the work went on after failures without the user already. It counts anew with what the user does about the work: their own
     * answer to any question or form, here or from the phone, a text of theirs, stopping, another conversation, and bringing an agent back.
     */
    // TEST:ui.test.ts[once]
    const once = new Once(tasks);
    /** Whether a question beside the work was answered since everything was taken back the last time. */
    let besideAnswered = false;
    /**
     * Answers a question and takes it off the window. `alone` tells how long it waited in seconds when the user did not answer it, and
     * `request` which request of a phone did.
     */
    const answer = (at: number, question: Question | undefined, { alone, request }: { alone?: number; request?: string } = {}) => {
      const choice = question?.choices[at];
      if (!question || !choice) return;
      const how = request !== undefined ? "phone" : alone === undefined ? "computer" : "alone";
      askFile?.ended(question, { how, button: at, ...(request === undefined ? {} : { request }) });
      if (alone === undefined) once.renew();
      else if (onlyOnce(question.title)) once.use();
      send(choice.reply);
      expectTurn();
      if (question.beside !== undefined) besideAnswered = true;
      talk.answered(question, choice.label, alone, request !== undefined);
      screen.update();
      tellStatus();
    };
    /** Agrees to the questions that the user does not want to see at all, before the window shows them. */
    // TEST:ui.test.ts[at once]
    const agreeAtOnce = () => {
      for (const question of [...talk.questions]) {
        const at = agreesAt(question);
        // What the user put aside they want to decide themselves. What has to be shown is counted down for in the window.
        if (at === undefined || screen.isAside(question) || alwaysShown(question.title)) continue;
        try {
          const { on, seconds } = readSettings(file).unattended.confirmations;
          if (on && seconds === 0) answer(at, question, { alone: 0 });
        } catch {
          // With a mistake in the settings the user is asked, as always.
        }
      }
    };
    /** Whether the user said something that pi has not begun to work on. */
    let asked = false;
    /** Whether a turn can still come of an answer. */
    let expected = false;
    /** Ends that, unless pi works by then. */
    let expectation: NodeJS.Timeout | undefined;
    /** Whether pi shortens the conversation now. It does so by itself, too, also at the start of a run before it says that one began. */
    let compacting = false;
    /** Whether pi is at something that an answer may have to wait for. */
    const occupied = () => talk.busy || talk.shortening || compacting;
    /**
     * Holds the change to a newer version after an answer, because pi loses what it has not worked on when it ends. Whether a turn comes of
     * it cannot be known here: a call that still waits just goes on, and nobody needs the answer when its thread is over. One that comes at
     * the end of a run, or while the conversation is shortened, is told only after that. So this ends once pi was at rest for a while, and
     * not with the next turn.
     */
    // TEST:ui.test.ts[renew]
    const expectTurn = () => {
      expected = true;
      clearTimeout(expectation);
      expectation = setTimeout(() => {
        // The end of that begins it anew.
        if (occupied()) return;
        expected = false;
        renewWhenIdle();
      }, TURN_WITHIN);
      expectation.unref();
    };
    /** How far the change to a newer version is. */
    let renewal: Renewal | undefined;
    /** Whether that change was asked for from the phone. */
    let fromPhone = false;
    /** The installed version when it was newer than this one at the last look. */
    let installed: string | undefined;
    /** Which change to a version went wrong the last time, and how. */
    let failed: { version: string; how: OpenRenewal["failed"] } | undefined;
    /** Looks which newer version is installed. It only reads a file. */
    const newer = () => (installed = resume?.newer());
    /**
     * What the phone is told about a newer version. One that is only published is no matter for it, and neither is a restart for the plugins.
     */
    // TEST:ui.test.ts[renew]
    const change = (): Change => {
      if (renewal && renewal.step !== "offered") {
        const { version, step } = renewal;
        return { underWay: true, ...(version === VERSION ? {} : { renewal: { version, step } }) };
      }
      if (!installed) return {};
      return { renewal: { version: installed, step: "offered", ...(failed?.version === installed ? { failed: failed.how } : {}) } };
    };
    const showRenewal = (next?: Renewal) => {
      renewal = next;
      screen.renewal = next;
      screen.update();
    };
    /** The newest version that is known to be published. */
    let published: string | undefined;
    /** When it was asked for last. */
    let askedAt: number | undefined;
    /** Looks whether a newer version was installed or is published. While the user waits for one, that one stays named. */
    const look = () => {
      if (closed || (renewal && renewal.step !== "offered")) return;
      newer();
      const away = published !== undefined && isNewer(published, installed ?? VERSION);
      const version = away ? published : installed;
      if (version === renewal?.version && away === (renewal?.away === true)) return;
      showRenewal(version ? { version, step: "offered", ...(away ? { away } : {}) } : undefined);
    };
    /** Looks for a newer version on this computer, and on the network when that was not done lately. There is no timer for either. */
    // TEST:ui.test.ts[looked for]
    const lookEverywhere = async () => {
      look();
      if (!resume || closed || (askedAt !== undefined && Math.abs(Date.now() - askedAt) < ASK_AFTER)) return;
      askedAt = Date.now();
      // Without a network the version that was found before still counts.
      published = (await resume.published()) ?? published;
      look();
    };
    /** Gives the place to the newer version as soon as nothing is under way. */
    const renewWhenIdle = () => {
      // Whoever is at the phone may be filling in a form by now, which would be lost. At the computer one sees it and decides oneself.
      if (fromPhone && screen.asks.length) return;
      if (closed || renewal?.step !== "waiting" || talk.busy || talk.shortening || asked || expected || talk.questions.some(({ beside }) => beside === undefined) || ending) return;
      try {
        resume!.renew(screen.draft);
      } catch (error) {
        talk.note(`dgrm could not restart: ${clean((error as Error).message)}`, "error");
        failed = { version: renewal.version, how: "restart" };
        showRenewal({ ...renewal, step: "offered" });
        return look();
      }
      // The terminal keeps its command: should the change fail, a restart of the terminal still brings the commander back.
      quit();
    };
    /** Changes to the version that is offered, or takes that back while it waits. `phone` tells that it was asked for there. */
    const renew = async (phone = false) => {
      if (!renewal || renewal.step === "trying" || renewal.step === "installing") return;
      let { version } = renewal;
      if (renewal.step === "waiting") {
        // The own version is never offered: it was only to start again.
        showRenewal(version === VERSION ? undefined : { version, step: "offered" });
        return look();
      }
      fromPhone = phone;
      if (renewal.away) {
        showRenewal({ version, step: "installing", away: true });
        const failure = await resume!.install();
        if (ending || closed) return;
        // An even newer one can have come out since it was offered.
        newer();
        if (failure || !installed) {
          talk.note(`dgrm ${version} was not installed, so ${VERSION} goes on here. ${clean(failure ?? "")}`.trim(), "error");
          return showRenewal({ version, step: "offered", away: true });
        }
        version = installed;
      } else {
        // What starts is what is installed now, which can be newer than what was offered here.
        version = newer() ?? version;
      }
      failed = undefined;
      showRenewal({ version, step: "trying" });
      const problem = await resume!.tryNewer();
      if (ending || closed) return;
      if (problem) {
        talk.note(`dgrm ${version} does not start, so ${VERSION} goes on here. ${clean(problem)}`, "error");
        failed = { version, how: "check" };
      }
      showRenewal({ version, step: problem ? "offered" : "waiting" });
      // One that is only published may have been offered here before the phone asked for the installed one.
      if (problem) look();
      renewWhenIdle();
    };
    /**
     * Gives every question its harmless answer for which a run waits, because that could not end otherwise. One beside the work stays: when
     * it has to go, our extension takes it back, and that is no answer.
     */
    // TEST:ui.test.ts[beside]
    const declineAll = () => {
      for (const question of talk.questions.filter(({ beside }) => beside === undefined)) {
        // Nobody chose that button, so for a phone these questions are just gone.
        askFile?.ended(question, { how: "gone" });
        answer(question.choices.length - 1, question);
      }
    };
    /** Gives pi a text of the user. While the commander works it steers it; otherwise it starts a run. */
    const tell = ({ text, pictures }: Said) => {
      asked = !talk.busy;
      // The run may be over already although its end was not read here yet: then this begins a turn of its own.
      if (talk.busy) expectTurn();
      send({ id: "say", type: "prompt", message: asText(text), ...(pictures.length ? { images: pictures } : {}), streamingBehavior: "steer" });
    };
    /**
     * Takes a text of the user, with the pictures that they name in it. `own` is what of it they wrote themselves, `note` a line about it,
     * which pi does not get.
     */
    // TEST:ui.test.ts[pictures]
    const say = (text: string, own = text, note?: string) => {
      if (!isAlone(text)) once.renew();
      talk.said(text);
      if (note) talk.note(note, "info");
      const { pictures, left } = picturesIn(own);
      if (pictures.length) talk.note(pictures.length > 1 ? `${pictures.length} pictures were sent along` : "The picture was sent along", "info");
      if (left.length) talk.note(`Not sent along: ${left.map(oneLine).join(", ")}. ${PICTURE_LIMITS}`, "warning");
      if (talk.shortening) held.push({ text, pictures });
      else tell({ text, pictures });
      screen.update();
      // It may have been the answer that the terminal was told about.
      tellStatus();
    };
    /** Starts the installed version as the button here does. One that is only published was not asked for. */
    const renewInstalled = (version: string, phone = false) => {
      showRenewal({ version, step: "offered" });
      void renew(phone);
    };
    /** Does what a phone wants with the question on top, as if it was done here, or the restart it asks for. */
    // TEST:ui.test.ts[reply, renew]
    const actFor = (move: Move, request: string) => {
      if (move.kind === "touch") return screen.touch();
      if (move.kind === "renew") {
        // Under way already: asking once more would take it back.
        if (change().underWay || !installed) return;
        talk.note("Restart asked from the phone", "info");
        return renewInstalled(installed, true);
      }
      screen.restKeys();
      if (move.kind === "card") {
        const top = screen.asks[0]?.about;
        return answer(move.button, talk.questions.find((each) => each === top), { request });
      }
      const { asked: questions } = talk;
      askFile?.ended(questions, { how: "phone", request });
      talk.asked = [];
      const own = move.answers.map((each) => each.own ?? "").join("\n");
      say(answersText(questions, move.answers), own, "These answers came from the phone.");
    };
    /** Looks for answers from the phone. */
    const takeReplies = () => {
      // Only asked for when there is a request, so what is installed is looked at right then.
      if (!ending) askFile?.look(() => screen.asks, actFor, () => (newer(), change()));
    };
    /** Moves the commander to a model. */
    const use = (choice: Choice, quiet = false) => {
      wanted = { ...choice, quiet };
      const slash = choice.model.indexOf("/");
      // pi does not keep a model set this way as its default.
      send({ id: "use", type: "set_model", provider: choice.model.slice(0, slash), modelId: choice.model.slice(slash + 1) });
    };
    const screen: Screen = new Screen(
      talk,
      {
        renew: () => void renew(),
        returned: () => void setTimeout(lookEverywhere, LOOK_DELAY).unref(),
        // TEST:ui.test.ts[plugins]
        reload: () => {
          if (renewal && renewal.step !== "offered") return;
          // Whatever is installed is what starts next, so a newer version is tried out first here, too. One that is only published was
          // not asked for with this button.
          newer();
          if (installed) return renewInstalled(installed);
          fromPhone = false;
          showRenewal({ version: VERSION, step: "waiting" });
          renewWhenIdle();
        },
        say: (text, own) => say(text, own),
        stop: () => {
          once.renew();
          declineAll();
          send({ type: "abort" });
        },
        // TEST:ui.test.ts[beside]
        takeBack: () => {
          once.renew();
          if (!besideAnswered) return false;
          besideAnswered = false;
          declineAll();
          // The extension stops the run itself: only so what was answered is gone before the run ends.
          send({ id: "stop", type: "prompt", message: `/${STOP_ALL} ${STOP_RUN}` });
          return true;
        },
        // Our extension does it: it knows the agents, and it keeps their news from waking the commander again.
        stopAll: () => {
          once.renew();
          declineAll();
          send({ id: "stop", type: "prompt", message: `/${STOP_ALL}` });
        },
        // TEST:ui.test.ts[window: Enter]
        bringBack: (task) => {
          once.renew();
          talk.note(`Bringing ${task} back …`, "info");
          send({ id: "back", type: "prompt", message: `/${BRING_BACK} ${task}` });
          screen.update();
        },
        conversations: () => (resume ? conversationsOf(resume.conversations, remembered) : []),
        resume: (path) => {
          once.renew();
          declineAll();
          screen.footer.leaving();
          send({ id: "resume", type: "switch_session", sessionPath: path });
        },
        shorten: () => {
          talk.shortening = true;
          send({ id: "compact", type: "compact" });
          screen.update();
        },
        restart: () => {
          once.renew();
          declineAll();
          talk.clear();
          screen.footer.leaving();
          send({ id: "new", type: "new_session" });
          screen.update();
        },
        waits: (question) => once.waits(question),
        answer: (question, at, alone) => answer(at, question, { alone }),
        turned: () => tellStatus(),
        shown: writeAsks,
        ended: (about, end) => askFile?.ended(about, end),
        // The user ends the commander, so the terminal must not bring it back. After a signal it may: the terminal or the computer
        // ends then, not the wish for a commander.
        quit: () => {
          tellTerminal();
          quit();
        },
        models: () => send({ id: "models", type: "get_available_models" }),
        use: (choice) => use(choice),
        // TEST:ui.test.ts[preset]
        switched: (name) => talk.note(`This space uses the preset "${name}" now. Agents that are open change with their next instruction.`, "info"),
      },
      {
        read: () => readSettings(file, chosenPreset(preset)),
        write: (change) => writeSettings(file, change, chosenPreset(preset)),
        choose: (id) => {
          if (preset !== undefined) choosePreset(preset, id);
        },
        antigravity: () => findBridge(environment) !== undefined,
        plugins: () => installedPlugins(environment),
        outdated,
        places: () => [{ name: "Settings", path: file }, ...(tasks === undefined ? [] : [{ name: "Tasks and conversations of this space", path: tasks }])],
      },
      terminal,
      shareStore(environment),
    );

    const status = new StatusReporter((now) => screen.report(now));
    /** Whether an agent of the commander works. */
    let agentsWork = false;
    /** Tells the terminal what the commander does now. */
    const tellStatus = () => {
      if (!ending) status.update(screen.waitsFor, agentsWork);
    };

    /** Takes the answers that belong to the settings; tells whether it was one. */
    const forSettings = (record: PiRecord): boolean => {
      if (record.command === "get_available_models") {
        const found: any[] = record.success ? record.data.models : [];
        screen.setModels(found.map(({ provider, id }) => `${provider}/${id}`).filter(isModelName).sort());
        if (!record.success) screen.tell(`pi gave no models: ${clean(record.error)}`, "error");
      } else if (record.command === "set_model" && wanted) {
        const { quiet, ...choice } = wanted;
        const { model, thinking } = choice;
        wanted = undefined;
        if (!record.success) {
          const text = `The commander could not move to ${model}: ${clean(record.error)}`;
          screen.tell(text, "error");
          talk.note(text, "error");
          return true;
        }
        // Only now: pi sets a level of its own with every change of the model.
        if (thinking) send({ type: "set_thinking_level", level: thinking });
        moved = choice;
        askState();
        if (quiet) return true;
        const text = `The commander now uses ${model}.`;
        screen.tell(text, "info");
        talk.note(text, "info");
      } else return false;
      return true;
    };

    /** Takes the answers to the commands of the box; tells whether it was one. */
    // TEST:ui.test.ts[commands]
    const forCommands = ({ command, success, data, error }: PiRecord): boolean => {
      if (command === "compact") {
        talk.shortening = false;
        const { tokensBefore: before, estimatedTokensAfter: after } = data ?? {};
        const sizes = before && after ? `, from about ${Math.round(before / 1000)}k to ${Math.round(after / 1000)}k tokens` : "";
        if (success) talk.note(`The older part of the conversation is shortened${sizes}.`, "info");
        else talk.note(`The conversation was not shortened: ${clean(error)}`, "warning");
        held.splice(0).forEach(tell);
        return true;
      }
      if (!success || data?.cancelled) return false;
      if (command === "switch_session") {
        talk.clear();
        send({ id: "history", type: "get_messages" });
      } else if (command !== "new_session") return false;
      askState();
      if (moved) use(moved, true);
      return true;
    };

    child.stdout.on(
      "data",
      records((record) => {
        const before = occupied();
        if (record.type === "compaction_start" || record.type === "compaction_end") compacting = record.type === "compaction_start";
        if (record.type === "agent_start" || (record.command === "prompt" && !record.success)) asked = false;
        // First of all and with every record, see there.
        const reply = talk.apply(record);
        screen.footer.take(record);
        // A pi that does not know the question leaves the numbers out, and nobody has to be told.
        const numbers = record.type === "response" && record.command === "get_session_stats";
        if (numbers) counting = false;
        askNumbers();
        if (record.type === "response") {
          if (!heard) resume?.works?.();
          heard = true;
          if (numbers || forSettings(record) || forCommands(record)) {
            // Done there.
          } else if (!record.success) talk.note(`Not done: ${clean(record.error)}`, "error");
          else if (record.command === "get_messages") talk.load(record.data.messages);
          else if (record.command === "get_state") {
            describe(record.data);
            remember(record.data.sessionFile);
          }
        } else {
          // The commander may have gone on with another of its models, and pi does not tell.
          if (record.type === "agent_settled") askState();
          if (reply) send(reply);
        }
        status.take(record);
        agreeAtOnce();
        // The window first: new questions bring back a form that was put aside, and that is what the terminal is told.
        screen.update();
        tellStatus();
        // What was answered meanwhile is told only now.
        if (expected && before && !occupied()) expectTurn();
        renewWhenIdle();
      }),
    );
    child.stderr.on("data", (piece) => (said = (said + piece).slice(-KEPT)));
    // Writing to a pi that just ended must not end this program: the exit is reported below.
    child.stdin.on("error", () => {});
    // So must writing to a terminal that was closed.
    process.stdout.on("error", () => {});

    // The terminal is raw, so Ctrl-C arrives as a key. A signal from outside closes the window and ends pi.
    for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) process.on(signal, quit);

    const reader = tasks === undefined ? undefined : new ExchangeReader(tasks);
    /** Shows what was said since the last look. The files are read only, so this window is never in the way of the commander. */
    const readAgents = () => {
      try {
        const exchanges = reader?.read();
        if (!exchanges) return;
        screen.exchanges = exchanges;
        agentsWork = exchanges.some(({ agent }) => agent.state === "working");
        tellStatus();
      } catch {
        // The folder cannot be read. The commander needs it, too, and says so.
      }
    };
    /**
     * Tidies up what was sent although nothing waits, writes the question once more when that did not work, and tells the phone of a version
     * that was installed meanwhile. The line in this window waits until the user comes back (owner's decision of 2026-12-27).
     */
    const lookAfterPhone = () => {
      newer();
      takeReplies();
      writeAsks();
      // What a restart from the phone waited for can go without another record of pi.
      renewWhenIdle();
    };
    // At once, or the window would say for a moment that there are no agents.
    readAgents();
    const timers = [
      setInterval(readAgents, READ_EVERY),
      setInterval(lookAfterPhone, TIDY_EVERY),
      setInterval(() => void (askFile?.awaits && takeReplies()), REPLY_EVERY),
    ];
    child.on("error", (error) => {
      timers.forEach(clearInterval);
      askFile?.remove();
      status.stop();
      close();
      reject(error);
    });
    child.on("close", (code, signal) => {
      timers.forEach(clearInterval);
      askFile?.remove();
      status.stop();
      close();
      const result = code ?? 128 + (signal ? constants.signals[signal] : 0);
      // A plugin that does not load ends pi, and without a commander there is no window to switch it off in.
      if (!ending && result !== 0 && !heard && resume?.without) resume.without(clean(said), screen.draft);
      else if (!ending && result !== 0) {
        const how = signal ? `It was ended by ${signal}.` : `Its exit status was ${result}.`;
        // What was not given to pi yet is still the user's as well.
        const draft = [...held.map(({ text }) => text), screen.draft].filter(Boolean).join("\n");
        // It says itself what is known when the commander stays closed.
        if (heard && crashed(result) && resume?.crashed) resume.crashed(`${how} ${clean(said)}`.trim(), draft);
        else {
          if (said) process.stderr.write(`${clean(said)}\n`);
          if (!heard) resume?.unstarted?.();
        }
      }
      resolve(result);
    });

    tellTerminal(resume?.argv);
    describe();
    if (resume?.crash) {
      talk.note(`pi ended unexpectedly, so the commander was started again and goes on. When it happens again within ten minutes, it stays closed. ${resume.crash}`, "error");
    }
    if (resume?.failure) {
      talk.note(`pi did not start with your plugins, so the commander runs without them. Switch off the broken one with /setting, under Plugins. ${resume.failure}`, "error");
    }
    if (resume?.untested) {
      talk.note(`pi ${resume.untested} is newer than the newest one dgrm was tested with (${NEWEST_PI}). When something does not work, look for a newer dgrm first.`, "warning");
    }
    if (resume?.draft) screen.draft = resume.draft;
    screen.start();
    void lookEverywhere();
    readAgents();
    tellStatus();
    // What an earlier conversation held, when pi goes on with one.
    send({ id: "history", type: "get_messages" });
    askState();
  });
}
