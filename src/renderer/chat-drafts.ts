import type { Attachment, Message } from '../shared/types';

interface ChatDraft {
  text: string;
  attachments: Attachment[];
  mentions: string[];
  quote?: Message;
  replyTo?: string;
  publishTask: boolean;
}

const emptyDraft: ChatDraft = { text: '', attachments: [], mentions: [], publishTask: false };

// One entry per conversation for the lifetime of the open window.
export class ChatDraftEntry {
  private listeners = new Set<() => void>();
  private snapshot = { draft: emptyDraft, sending: false };
  private clientId?: string;

  read = () => this.snapshot;

  hasContent() {
    const { text, attachments, mentions, quote, publishTask } = this.snapshot.draft;
    return Boolean(text || attachments.length || mentions.length || quote || publishTask);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  edit(patch: Partial<ChatDraft>) {
    this.clientId = undefined;
    this.update({ ...this.snapshot.draft, ...patch }, this.snapshot.sending);
  }

  beginSend() {
    if (this.snapshot.sending) return;
    this.clientId ??= crypto.randomUUID();
    this.update(this.snapshot.draft, true);
    return this.clientId;
  }

  finishSend(sent: ChatDraft, accepted: boolean) {
    const clear = accepted && this.snapshot.draft === sent;
    if (clear) this.clientId = undefined;
    this.update(clear ? emptyDraft : this.snapshot.draft, false);
  }

  private update(draft: ChatDraft, sending: boolean) {
    this.snapshot = { draft, sending };
    for (const notify of this.listeners) notify();
  }
}
