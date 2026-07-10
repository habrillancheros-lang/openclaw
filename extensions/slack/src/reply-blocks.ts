import {
  normalizeMessagePresentation,
  renderMessagePresentationFallbackText,
} from "openclaw/plugin-sdk/interactive-runtime";
import type { InteractiveReply } from "openclaw/plugin-sdk/interactive-runtime";
// Slack plugin module implements reply blocks behavior.
import type { ReplyPayload } from "openclaw/plugin-sdk/reply-runtime";
import { parseSlackBlocksInput, SLACK_MAX_BLOCKS } from "./blocks-input.js";
import {
  buildSlackInteractiveBlocks,
  buildSlackPresentationBlocks,
  resolveSlackBlockOffsets,
  type SlackBlock,
} from "./blocks-render.js";
import {
  SLACK_REPLY_BUTTON_ACTION_ID,
  SLACK_REPLY_LINK_ACTION_ID,
  SLACK_REPLY_SELECT_ACTION_ID,
} from "./reply-action-ids.js";

export function resolveSlackReplyText(payload: ReplyPayload, text = payload.text): string {
  const presentation = normalizeMessagePresentation(payload.presentation);
  return presentation?.blocks.some((block) => block.type === "chart")
    ? renderMessagePresentationFallbackText({ text, presentation })
    : (text ?? "");
}

function normalizeSlackControlKeyValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeSlackControlKeyValue);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, normalizeSlackControlKeyValue(entry)]),
  );
}

function readGeneratedSlackControlRowKey(block: SlackBlock): string | undefined {
  const record = block as { block_id?: unknown; elements?: unknown; type?: unknown };
  if (record.type !== "actions" || typeof record.block_id !== "string") {
    return undefined;
  }
  const expectedElementType = /^openclaw_reply_buttons_[1-9]\d*$/.test(record.block_id)
    ? "button"
    : /^openclaw_reply_select_[1-9]\d*$/.test(record.block_id)
      ? "static_select"
      : undefined;
  if (!expectedElementType || !Array.isArray(record.elements) || record.elements.length === 0) {
    return undefined;
  }
  const elements = record.elements.map((element) => {
    if (!element || typeof element !== "object" || Array.isArray(element)) {
      return undefined;
    }
    const { action_id: actionId, ...content } = element as Record<string, unknown>;
    const generatedActionId =
      typeof actionId === "string" &&
      (expectedElementType === "button"
        ? actionId.startsWith(`${SLACK_REPLY_BUTTON_ACTION_ID}:`) ||
          actionId.startsWith(`${SLACK_REPLY_LINK_ACTION_ID}:`)
        : actionId.startsWith(`${SLACK_REPLY_SELECT_ACTION_ID}:`));
    return generatedActionId && content.type === expectedElementType ? content : undefined;
  });
  return elements.some((element) => element === undefined)
    ? undefined
    : JSON.stringify(normalizeSlackControlKeyValue(elements));
}

/** Append deprecated interactive blocks while removing only exact mirrors of portable controls. */
export function mergeSlackReplyBlocks(params: {
  interactive?: InteractiveReply;
  leadingBlocks?: readonly SlackBlock[];
  presentationBlocks?: readonly SlackBlock[];
}): SlackBlock[] {
  const leadingBlocks = [...(params.leadingBlocks ?? [])];
  const presentationBlocks = [...(params.presentationBlocks ?? [])];
  const interactiveBlocks = buildSlackInteractiveBlocks(
    params.interactive,
    resolveSlackBlockOffsets([...leadingBlocks, ...presentationBlocks]),
  );
  const mirroredRowCounts = new Map<string, number>();
  for (const block of presentationBlocks) {
    const key = readGeneratedSlackControlRowKey(block);
    if (key) {
      mirroredRowCounts.set(key, (mirroredRowCounts.get(key) ?? 0) + 1);
    }
  }
  const uniqueInteractiveBlocks = interactiveBlocks.filter((block) => {
    const key = readGeneratedSlackControlRowKey(block);
    const remaining = key ? (mirroredRowCounts.get(key) ?? 0) : 0;
    if (!key || remaining === 0) {
      return true;
    }
    mirroredRowCounts.set(key, remaining - 1);
    return false;
  });
  return [...leadingBlocks, ...presentationBlocks, ...uniqueInteractiveBlocks];
}

export function resolveSlackReplyBlocks(payload: ReplyPayload): SlackBlock[] | undefined {
  const slackData = payload.channelData?.slack;
  let channelBlocks: SlackBlock[] = [];
  if (slackData && typeof slackData === "object" && !Array.isArray(slackData)) {
    channelBlocks =
      (parseSlackBlocksInput((slackData as { blocks?: unknown }).blocks) as SlackBlock[]) ?? [];
  }
  const presentationBlocks = buildSlackPresentationBlocks(
    payload.presentation,
    resolveSlackBlockOffsets(channelBlocks),
  );
  const blocks = mergeSlackReplyBlocks({
    interactive: payload.interactive,
    leadingBlocks: channelBlocks,
    presentationBlocks,
  });
  if (blocks.length > SLACK_MAX_BLOCKS) {
    throw new Error(
      `Slack blocks cannot exceed ${SLACK_MAX_BLOCKS} items after interactive render`,
    );
  }
  return blocks.length > 0 ? blocks : undefined;
}
