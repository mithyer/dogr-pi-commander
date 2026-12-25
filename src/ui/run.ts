// Runs the commander in its own window: pi works as a child without a screen (`--mode rpc`), and this program draws.

import { spawn } from "node:child_process";
import { constants, homedir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { type Terminal, formatProgramResume, formatProgramResumeClear, takeProgramResumeToken } from "@earendil-works/pi-tui";
import { findBridge } from "../antigravity.ts";
import { folderOf } from "../conversation.ts";
import { installedPlugins, pluginsFor } from "../plugins.ts";
import { type Choice, isModelName, readSettings, settingsFile, writeSettings } from "../roles.ts";
import { VERSION } from "../version.ts";
import { ExchangeReader } from "./exchange.ts";
import { type Renewal, Screen } from "./screen.ts";
import { StatusReporter } from "./status.ts";
import { type PiRecord, Talk, clean } from "./talk.ts";
import { shareStore } from "./view.ts";

/** How long pi gets to end by itself before it is ended, in milliseconds. */
const END_WITHIN = 5000;

/** How much of what pi writes beside its records is kept, to say why it ended. */
const KEPT = 2000;

/** The time between two looks for a newer version, in milliseconds. */
const LOOK_EVERY = 5000;

/** The time between two looks at what the commander and its agents said to each other, in milliseconds. */
const READ_EVERY = 1000;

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
  /** Has the installed version take over once this window is closed. It gets what the user typed and did not send. */
  renew(draft: string): void;
  /**
   * Given when pi was started with extensions of the user: has the commander start once more without them after this window is closed,
   * because pi ended before it said anything. Gets what pi said about it, and what the user typed.
   */
  without?(why: string, draft: string): void;
  /** Why the extensions of the user were left out this time. */
  failure?: string;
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
 * @param tasks - the folder with the tasks of the space, to show its agents
 * @returns the exit status
 */
// TEST:ui.test.ts[window, agents]
export function runUi(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  terminal?: Terminal,
  resume?: Resume,
  tasks?: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    // Taken before pi starts: a program that inherits it could register a command of its own in place of this one.
    const token = resume ? takeProgramResumeToken() : undefined;
    const child = spawn(program, [...args, "--mode", "rpc"], { env: { ...process.env, ...env } });
    const talk = new Talk();
    const environment = { ...process.env, ...env };
    const file = settingsFile(environment);
    /** The folders of the user's extensions that this pi was started with. Ours is the last one. */
    const loaded = args.filter((_arg, at) => args[at - 1] === "-e").slice(0, -1).sort().join("\n");
    /** Whether the user wants others by now. */
    const outdated = () => {
      if (!resume) return false;
      const bridge = readSettings(file).antigravity ? findBridge(environment) : undefined;
      const now = [...(bridge ? [bridge.extension] : []), ...pluginsFor("commander", environment).map(({ folder }) => folder)];
      return now.sort().join("\n") !== loaded;
    };
    /** The model the commander is being moved to. */
    let wanted: Choice | undefined;
    /** The last words of pi outside its records. */
    let said = "";
    let ending = false;
    /** Whether pi answered anything. One that did not has not even loaded its extensions. */
    let heard = false;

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
      tellStatus();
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
    /** Changes to the version that is offered, or takes that back while it waits. */
    const renew = async () => {
      if (!renewal || renewal.step === "trying") return;
      const { version } = renewal;
      if (renewal.step === "waiting") {
        // The own version is never offered: it was only to start again.
        showRenewal(version === VERSION ? undefined : { version, step: "offered" });
        return look();
      }
      showRenewal({ version, step: "trying" });
      const problem = await resume!.tryNewer();
      if (ending) return;
      if (problem) talk.note(`dgrm ${version} does not start, so ${VERSION} goes on here. ${clean(problem)}`, "error");
      showRenewal({ version, step: problem ? "offered" : "waiting" });
      renewWhenIdle();
    };
    const screen: Screen = new Screen(
      talk,
      {
        renew,
        // TEST:ui.test.ts[plugins]
        reload: () => {
          look();
          // Whatever is installed is what starts next, so a newer version is tried out first here, too.
          if (renewal) return void (renewal.step === "offered" && renew());
          showRenewal({ version: VERSION, step: "waiting" });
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
        antigravity: () => findBridge(environment) !== undefined,
        plugins: () => installedPlugins(environment),
        outdated,
      },
      terminal,
      shareStore(environment),
    );

    const status = new StatusReporter((now) => screen.report(now));
    /** Whether an agent of the commander works. */
    let agentsWork = false;
    /** Tells the terminal what the commander does now. */
    const tellStatus = () => {
      if (!ending) status.update(talk.questions[0]?.title, agentsWork);
    };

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
          heard = true;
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
        status.take(record);
        tellStatus();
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
    const timers = [setInterval(look, LOOK_EVERY), setInterval(readAgents, READ_EVERY)];
    child.on("error", (error) => {
      timers.forEach(clearInterval);
      status.stop();
      close();
      reject(error);
    });
    child.on("close", (code, signal) => {
      timers.forEach(clearInterval);
      status.stop();
      close();
      const result = code ?? 128 + (signal ? constants.signals[signal] : 0);
      // A plugin that does not load ends pi, and without a commander there is no window to switch it off in.
      if (!ending && result !== 0 && !heard && resume?.without) resume.without(clean(said), screen.draft);
      else if (!ending && result !== 0 && said) process.stderr.write(`${clean(said)}\n`);
      resolve(result);
    });

    tellTerminal(resume?.argv);
    describe();
    if (resume?.failure) {
      talk.note(`pi did not start with your plugins, so the commander runs without them. Switch off the broken one behind Plugins. ${resume.failure}`, "error");
    }
    if (resume?.draft) screen.draft = resume.draft;
    screen.start();
    look();
    readAgents();
    tellStatus();
    // What an earlier conversation held, when pi goes on with one.
    send({ id: "history", type: "get_messages" });
    askState();
  });
}
