import { Box, Text, useApp, useInput } from "ink";

export interface PressAnyKeyProps {
  onResolve: (quit: boolean) => void;
}

export function PressAnyKey({ onResolve }: PressAnyKeyProps) {
  const { exit } = useApp();

  useInput((input, key) => {
    const quit = input === "q" || input === "Q" || (key.ctrl && input === "c");
    onResolve(quit);
    exit();
  });

  return (
    <Box marginTop={1}>
      <Text dimColor> Press any key to return to the TUI… (q to quit)</Text>
    </Box>
  );
}
