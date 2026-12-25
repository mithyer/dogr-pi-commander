// Runs the commander in its own window: pi works as a child without a screen (`--mode rpc`), and this program draws.

import { spawn } from "node:child_process";
import { constants, homedir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { type Terminal, formatProgramResume, formatProgramResumeClear, takeProgramResumeToken } from "@earendil-works/pi-tui";
import { findBridge } from "../antigravity.ts";
import { folderOf } from "../conversation.ts";
import { type Choice, isModelName, readSettings, settingsFile, writeSettings } from "../roles.ts";
import { VERSION } from "../version.ts";
import { type Renewal, Screen } from "./screen.ts";
import { type PiRecord, Talk, clean } from "./talk.ts";

/** How long pi gets to end by itself before it is ended, in milliseconds. */
const END_WITHIN = 5000;

/** How much of what pi writes beside its records is kept, to say why it ended. */
const KEPT = 2000;

/** The time between two looks for a newer version, in milliseconds. */
const LOOK_EVERY = 5000;

/** What lets the commander come back as it was, after its terminal restarted or as a newer version. */
export interface Resume {
  /** The command that starts this commander again. */
  argv: string[];
  /** Keeps the session file of the conversation that runs now. */
  remember(session: string): void;
  /** What the user had typed when this version took over from the one before. */
  draft?: string;
  /** Names the installed version when it is newer than this one. */
  newer(): string | undefined;
  /** Finds out whether that version would start; gives what stands against it. */
  tryNewer(): Promise<string | undefined>;
  /** Has that version take over once this window is closed. It gets what the user typed and did not send. */
  renew(draft: string): void;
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
 * @returns the exit status
 */
// TEST:ui.test.ts[window]
export function runUi(program: string, args: string[], env: NodeJS.ProcessEnv, terminal?: Terminal, resume?: Resume): Promise<number> {
  return new Promise((resolve, reject) => {
    // Taken before pi starts: a program that inherits it could register a command of its own in place of this one.
    const token = resume ? takeProgramResumeToken() : undefined;
    const child = spawn(program, [...args, "--mode", "rpc"], { env: { ...process.env, ...env } });
    const talk = new Talk();
    const file = settingsFile({ ...process.env, ...env });
    /** The model the commander is being moved to. */
    let wanted: Choice | undefined;
    /** The last words of pi outside its records. */
    let said = "";
    let ending = false;

    /** Gives the terminal back. It may be gone already; the claim of the space has to be given back all the same. */
    const close = () => {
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
    /** Asks pi which conversation runs and with which model. */
    const askState = () => send({ id: "state", type: "get_state" });
    /** Says under the logo what runs here. pi works in the folder of a conversation it goes on with, wherever this program started. */
    const describe = (state: PiRecord = {}) => {
      const { model, thinkingLevel: level, sessionFile } = state;
      const cwd = (sessionFile && folderOf(sessionFile)) || process.cwd();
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
      child.stdin.end();
      setTimeout(() => child.kill(), END_WITHIN).unref();
    };
    /** Answers a question and takes it off the window. */
    const answer = (at: number, question = talk.questions[0]) => {
      const choice = question?.choices[at];
      if (!question || !choice) return;
      send(choice.reply);
      talk.answered(question, choice.label);
      screen.update();
    };
    /** Whether the user said something that pi has not begun to work on. */
    let asked = false;
    /** How far the change to a newer version is. */
    let renewal: Renewal | undefined;
    const showRenewal = (next?: Renewal) => {
      renewal = next;
      screen.renewal = next;
      screen.update();
    };
    /** Looks whether a newer version was installed. While the user waits for one, that one stays named. */
    const look = () => {
      if (renewal && renewal.step !== "offered") return;
      const version = resume?.newer();
      if (version !== renewal?.version) showRenewal(version ? { version, step: "offered" } : undefined);
    };
    /** Gives the place to the newer version as soon as nothing is under way. */
    const renewWhenIdle = () => {
      if (renewal?.step !== "waiting" || talk.busy || asked || talk.questions.length || ending) return;
      try {
        resume!.renew(screen.draft);
      } catch (error) {
        talk.note(`dgrm could not restart: ${clean((error as Error).message)}`, "error");
        return showRenewal({ ...renewal, step: "offered" });
      }
      // The terminal keeps its command: should the change fail, a restart of the terminal still brings the commander back.
      quit();
    };
    const screen: Screen = new Screen(
      talk,
      {
        renew: async () => {
          if (!renewal || renewal.step === "trying") return;
          if (renewal.step === "waiting") return showRenewal({ ...renewal, step: "offered" });
          const { version } = renewal;
          showRenewal({ version, step: "trying" });
          const problem = await resume!.tryNewer();
          if (ending) return;
          if (problem) talk.note(`dgrm ${version} does not start, so ${VERSION} goes on here. ${clean(problem)}`, "error");
          showRenewal({ version, step: problem ? "offered" : "waiting" });
          renewWhenIdle();
        },
        say: (text) => {
          talk.said(text);
          asked = !talk.busy;
          // While the commander works the text steers it; otherwise it starts a run.
          send({ id: "say", type: "prompt", message: asText(text), streamingBehavior: "steer" });
          screen.update();
        },
        stop: () => {
          // A run that waits for an answer cannot end: every question gets the harmless one first.
          while (talk.questions.length) answer(talk.questions[0]!.choices.length - 1);
          send({ type: "abort" });
        },
        restart: () => {
          while (talk.questions.length) answer(talk.questions[0]!.choices.length - 1);
          talk.clear();
          send({ id: "new", type: "new_session" });
          screen.update();
        },
        answer: (question, at) => answer(at, question),
        // The user ends the commander, so the terminal must not bring it back. After a signal it may: the terminal or the computer
        // ends then, not the wish for a commander.
        quit: () => {
          tellTerminal();
          quit();
        },
        models: () => send({ id: "models", type: "get_available_models" }),
        use: (choice) => {
          wanted = choice;
          const slash = choice.model.indexOf("/");
          // pi does not keep a model set this way as its default.
          send({ id: "use", type: "set_model", provider: choice.model.slice(0, slash), modelId: choice.model.slice(slash + 1) });
        },
      },
      {
        read: () => readSettings(file),
        write: (change) => writeSettings(file, change),
        antigravity: () => findBridge({ ...process.env, ...env }) !== undefined,
      },
      terminal,
    );

    /** Takes the answers that belong to the models page; tells whether it was one. */
    const forModels = (record: PiRecord): boolean => {
      if (record.command === "get_available_models") {
        const found: any[] = record.success ? record.data.models : [];
        screen.setModels(found.map(({ provider, id }) => `${provider}/${id}`).filter(isModelName).sort());
        if (!record.success) screen.tell(`pi gave no models: ${clean(record.error)}`, "error");
      } else if (record.command === "set_model" && wanted) {
        const { model, thinking } = wanted;
        wanted = undefined;
        if (!record.success) {
          const text = `The commander could not move to ${model}: ${clean(record.error)}`;
          screen.tell(text, "error");
          talk.note(text, "error");
          return true;
        }
        // Only now: pi sets a level of its own with every change of the model.
        if (thinking) send({ type: "set_thinking_level", level: thinking });
        askState();
        const text = `The commander now uses ${model}.`;
        screen.tell(text, "info");
        talk.note(text, "info");
      } else return false;
      return true;
    };

    child.stdout.on(
      "data",
      records((record) => {
        if (record.type === "agent_start" || (record.command === "prompt" && !record.success)) asked = false;
        if (record.type === "response") {
          if (forModels(record)) {
            // Shown on the page already.
          } else if (!record.success) talk.note(`Not done: ${clean(record.error)}`, "error");
          else if (record.command === "get_messages") talk.load(record.data.messages);
          else if (record.command === "get_state") {
            describe(record.data);
            remember(record.data.sessionFile);
          } else if (record.command === "new_session") askState();
        } else {
          // The commander may have gone on with another of its models, and pi does not tell.
          if (record.type === "agent_settled") askState();
          const reply = talk.apply(record);
          if (reply) send(reply);
        }
        screen.update();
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

    const looking = setInterval(look, LOOK_EVERY);
    child.on("error", (error) => {
      clearInterval(looking);
      close();
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearInterval(looking);
      close();
      const status = code ?? 128 + (signal ? constants.signals[signal] : 0);
      if (!ending && status !== 0 && said) process.stderr.write(`${clean(said)}\n`);
      resolve(status);
    });

    tellTerminal(resume?.argv);
    describe();
    if (resume?.draft) screen.draft = resume.draft;
    screen.start();
    look();
    // What an earlier conversation held, when pi goes on with one.
    send({ id: "history", type: "get_messages" });
    askState();
  });
}
