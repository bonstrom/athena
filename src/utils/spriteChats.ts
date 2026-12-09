/**
 * Sprite chats live in the Pixel Art view; listing them as ordinary topics
 * would show a conversation with no canvas next to it. Every topic list
 * (sidebar, home page shortcuts) filters them out with this helper.
 */
export function withoutSpriteChats<T extends { id: string }>(
  topics: readonly T[],
  pixelDocuments: readonly { chatTopicId?: string }[],
): T[] {
  const spriteChatIds = new Set(
    pixelDocuments.map((document) => document.chatTopicId).filter((id): id is string => Boolean(id)),
  );
  return topics.filter((topic) => !spriteChatIds.has(topic.id));
}
