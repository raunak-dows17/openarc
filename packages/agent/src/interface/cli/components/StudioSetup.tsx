import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
import { useRef, useState } from "react";
import type { CreatorProfileInput } from "../../../application/use-cases/studio/ManageCreatorProfiles";

interface Step {
  key: keyof CreatorProfileInput;
  label: string;
  hint: string;
  fallback: string;
  list?: boolean;
  required?: boolean;
}

const STEPS: Step[] = [
  {
    key: "name",
    label: "Profile name",
    hint: "A short name for this channel or brand.",
    fallback: "My channel",
    required: true,
  },
  {
    key: "niche",
    label: "Niche",
    hint: "What is the channel about? OpenArc will not assume a niche.",
    fallback: "educational science explainer",
  },
  {
    key: "audience",
    label: "Audience",
    hint: "Who is this for?",
    fallback: "curious adults",
  },
  {
    key: "platforms",
    label: "Platforms",
    hint: "Comma-separated. TikTok is off by default.",
    fallback: "YouTube Shorts, Instagram Reels, YouTube long-form",
    list: true,
  },
  {
    key: "formats",
    label: "Formats",
    hint: "Comma-separated, such as shorts, long-form, mixed.",
    fallback: "shorts, long-form",
    list: true,
  },
  {
    key: "durationPolicy",
    label: "Duration policy",
    hint: "A fixed length, a range, or varies by topic.",
    fallback: "varies by topic",
  },
  {
    key: "language",
    label: "Language and accent",
    hint: "For the voiceover, such as Hinglish, English (India), or Hindi.",
    fallback: "Hinglish",
  },
  {
    key: "scriptStyle",
    label: "Script style",
    hint: "How the language should be written, such as Roman Hinglish or Devanagari.",
    fallback: "Roman Hinglish",
  },
  {
    key: "competitors",
    label: "Competitors",
    hint: "Comma-separated names or links. Optional.",
    fallback: "",
    list: true,
  },
  {
    key: "editor",
    label: "Editor",
    hint: "Canva, CapCut, Premiere Pro, DaVinci Resolve, or another tool.",
    fallback: "Canva",
  },
  {
    key: "visualStyle",
    label: "Visual style",
    hint: "What should the visuals and editing feel like?",
    fallback: "cinematic diagrams, clean typography",
  },
  {
    key: "notes",
    label: "Anything else",
    hint: "Optional constraints, banned topics, or goals.",
    fallback: "",
  },
];

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildInput(answers: Record<string, string>): CreatorProfileInput {
  const value = (key: keyof CreatorProfileInput): string =>
    answers[key] ?? STEPS.find((step) => step.key === key)?.fallback ?? "";

  return {
    name: value("name"),
    niche: value("niche"),
    audience: value("audience"),
    platforms: splitList(value("platforms")),
    formats: splitList(value("formats")),
    durationPolicy: value("durationPolicy"),
    language: value("language"),
    scriptStyle: value("scriptStyle"),
    tone: value("tone"),
    visualStyle: value("visualStyle"),
    competitors: splitList(value("competitors")),
    editor: value("editor"),
    notes: value("notes"),
  };
}

export function StudioSetup({
  onComplete,
  onCancel,
}: {
  onComplete: (input: CreatorProfileInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [value, setValue] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const handledRef = useRef(-1);
  const step = STEPS[index] ?? STEPS[0]!;

  useInput((_input, key) => {
    if (key.escape && !saving) onCancel();
  });

  const submit = async (raw: string): Promise<void> => {
    if (saving || handledRef.current === index) return;
    const answer = raw.trim() || step.fallback;
    if (step.required && !answer) {
      setError("This field is required.");
      return;
    }
    handledRef.current = index;
    setError(undefined);
    const nextAnswers = { ...answers, [step.key]: answer };
    setAnswers(nextAnswers);

    if (index < STEPS.length - 1) {
      setIndex(index + 1);
      setValue("");
      return;
    }

    setSaving(true);
    try {
      await onComplete(buildInput(nextAnswers));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      handledRef.current = -1;
      setSaving(false);
    }
  };

  return (
    <Box marginTop={1} borderStyle="round" borderColor="cyan" paddingX={1} flexDirection="column">
      <Box>
        <Text bold color="cyan">
          Studio setup
        </Text>
        <Text dimColor>{`  ${index + 1}/${STEPS.length}  ·  esc cancel`}</Text>
      </Box>
      <Text bold>{step.label}</Text>
      <Text dimColor>{step.hint}</Text>
      {step.fallback ? <Text dimColor>{`default: ${step.fallback}`}</Text> : null}
      <Box marginTop={1}>
        <Text color="cyan">{"❯ "}</Text>
        <TextInput
          key={step.key}
          value={value}
          onChange={(next) => {
            // Ink can coalesce fast keystrokes and Enter into one chunk.
            const newline = next.search(/[\r\n]/);
            if (newline === -1) {
              setValue(next);
              return;
            }
            const head = next.slice(0, newline).replace(/[\r\n]/g, "");
            setValue("");
            void submit(head);
          }}
          onSubmit={(next) => {
            setValue("");
            void submit(next);
          }}
          placeholder={step.fallback || "optional — press enter to skip"}
        />
      </Box>
      {error ? <Text color="red">{error}</Text> : null}
      {saving ? <Text color="yellow">saving profile…</Text> : null}
      <Text dimColor>{step.list ? "separate items with commas" : "enter accepts the displayed default"}</Text>
    </Box>
  );
}
