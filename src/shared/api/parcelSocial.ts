export type MailMessageDTO = {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  at: number;
};

export type MailThreadDTO = {
  id: string;
  postId: string;
  claimId: string | null;
  objectId: string | null;
  location: string;
  /** Seller's asking price when the inquiry was sent, or null for an unlisted parcel. */
  askingPrice: number | null;
  peerId: string;
  peerName: string;
  lastText: string;
  updatedAt: number;
  unread: boolean;
};

export type MailInboxResponse = { threads: MailThreadDTO[] };
export type MailThreadResponse = { thread: MailThreadDTO; messages: MailMessageDTO[]; before?: number };
export type GuestbookTarget = { claimId: string } | { objectId: string };
export type GuestbookResponse = {
  /** Where to address the owner of this board. An independently operated shop has its own board. */
  target: GuestbookTarget;
  claimId: string;
  objectId?: string;
  /** Buildings without a known owner have a public guestbook and no private recipient. */
  ownerId: string | null;
  ownerName: string | null;
  intro: MailMessageDTO | null;
  entries: MailMessageDTO[];
  before?: number;
};
