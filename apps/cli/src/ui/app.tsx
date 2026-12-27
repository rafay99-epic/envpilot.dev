import { basename } from "node:path";
import { useEffect, useState } from "react";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import { formatArgv } from "../lib/command-catalog.js";
import { getUser } from "../lib/config.js";
import {
  allChoices,
  checkEnvFile,
  describeEnvFile,
  homeChoices,
  readFolder,
  type Choice,
  type EnvCheck,
  type Folder,
  type StatusLine,
} from "./home.js";

const TONE_COLOR: Record<StatusLine["tone"], string | undefined> = {
  good: "green",
  attention: "yellow",
  quiet: undefined,
};

/** Everything but the list. Ink leaves lines behind once it fills the window. */
const OTHER_ROWS = 12;

function Row({ label, children }: React.PropsWithChildren<{ label: string }>) {
  return (
    <Box>
      <Box width={17} flexShrink={0}>
        <Text>{label}</Text>
      </Box>
      <Box flexDirection="column">{children}</Box>
    </Box>
  );
}

function FolderStatus({ folder, check }: { folder: Folder; check: EnvCheck }) {
  if (folder.kind === "signed-out") {
    return <Text>You are not signed in.</Text>;
  }
  if (folder.kind === "unlinked") {
    return (
      <>
        <Text>
          {folder.problem
            ? "This folder's connection to its project is damaged."
            : "This folder is not connected to a project yet."}
        </Text>
        {folder.problem && <Text color="yellow">{folder.problem}</Text>}
      </>
    );
  }
  const { project, envPath } = folder;
  return (
    <>
      <Row label="Project">
        <Text>
          {project.projectName || project.projectId}
          {project.organizationName && ` (${project.organizationName})`}
        </Text>
      </Row>
      <Row label="Environment">
        <Text>{project.environment}</Text>
      </Row>
      <Row label={basename(envPath)}>
        {describeEnvFile(check).map(({ text, tone }) => (
          <Text key={text} color={TONE_COLOR[tone]}>
            {text}
          </Text>
        ))}
      </Row>
    </>
  );
}

function Menu({ choices, selected }: { choices: Choice[]; selected: number }) {
  const { stdout } = useStdout();
  const height = Math.max(3, (stdout.rows ?? 24) - OTHER_ROWS);
  const first = Math.max(
    0,
    Math.min(selected - Math.floor(height / 2), choices.length - height)
  );
  return (
    <Box flexDirection="column" marginTop={1}>
      {choices.slice(first, first + height).map(({ label, argv }, row) => {
        const active = first + row === selected;
        return (
          <Text
            key={label}
            wrap="truncate"
            bold={active}
            color={active ? "green" : undefined}
          >
            {`${active ? "›" : " "} ${label.padEnd(34)}`}
            <Text dimColor bold={false}>
              {argv.length > 0 ? formatArgv(argv) : ""}
            </Text>
          </Text>
        );
      })}
    </Box>
  );
}

const ALL_COMMANDS: Choice = { label: "All commands", argv: [] };

export function CLIApp({ onSelect }: { onSelect: (argv: string[]) => void }) {
  const { exit } = useApp();
  const [folder, setFolder] = useState(readFolder);
  const [check, setCheck] = useState<EnvCheck>({ kind: "checking" });
  const [query, setQuery] = useState<string | null>(null);
  const [selectedLabel, setSelectedLabel] = useState<string>();

  useEffect(() => {
    if (folder.kind !== "linked") return;
    let open = true;
    void checkEnvFile(folder.project, folder.envPath).then((result) => {
      if (!open) return;
      setCheck(result);
      // An ended session signs this account out.
      const now = readFolder();
      if (now.kind === "signed-out") setFolder(now);
    });
    return () => {
      open = false;
    };
  }, [folder]);

  const searching = query !== null;
  const choices = searching
    ? allChoices(query)
    : [...homeChoices(folder, check), ALL_COMMANDS];
  // By name, because `Send my changes` joins the list once the check is done.
  const selected = Math.max(
    0,
    choices.findIndex(({ label }) => label === selectedLabel)
  );
  const choice = choices[selected];

  useInput((input, key) => {
    if (key.upArrow || key.downArrow) {
      const step = key.upArrow ? -1 : 1;
      const next = (selected + step + choices.length) % choices.length;
      return setSelectedLabel(choices[next]?.label);
    }
    if (key.return) {
      if (!choice) return;
      if (choice === ALL_COMMANDS) {
        setSelectedLabel(undefined);
        return setQuery("");
      }
      onSelect(choice.argv);
      return exit();
    }
    if (!searching) {
      if (key.escape || input.toLowerCase() === "q") exit();
      return;
    }
    if (key.escape) {
      setSelectedLabel(ALL_COMMANDS.label);
      return setQuery(null);
    }
    if (key.backspace || key.delete) {
      return setQuery((typed) => typed && typed.slice(0, -1));
    }
    if (!key.ctrl && !key.meta && input) {
      setQuery((typed) => (typed !== null ? typed + input : typed));
    }
  });

  const email = getUser()?.email;
  return (
    <Box flexDirection="column" paddingX={2} paddingY={1}>
      <Text>
        <Text bold color="green">
          Envpilot
        </Text>
        {folder.kind !== "signed-out" && email ? `  ${email}` : ""}
      </Text>

      <Box flexDirection="column" marginTop={1}>
        {searching ? (
          <Text>
            Find a command: {query}
            <Text inverse> </Text>
          </Text>
        ) : (
          <FolderStatus folder={folder} check={check} />
        )}
      </Box>

      <Menu choices={choices} selected={selected} />

      {searching && (
        <Box marginTop={1}>
          <Text wrap="truncate">
            {choice ? choice.description : "No command matches."}
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text dimColor>
          {searching
            ? "Type to search   ↑↓ Move   Enter Run   Esc Back"
            : "↑↓ Move   Enter Choose   Q Quit"}
        </Text>
      </Box>
    </Box>
  );
}
