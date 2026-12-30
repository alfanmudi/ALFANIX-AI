# ALFINIX AI Security Specification

## 1. Data Invariants
1. A verified Founder is determined exclusively via `request.auth.token.email_verified == true` matching the configured Founder email (`mudijoseph2@gmail.com`) or existence in the console-managed `/founders/{uid}` collection.
2. Clients cannot write to `/founders/{uid}` or assign themselves `role` / `isFounder` fields on `/users/{uid}`.
3. Public `/presence/founder` holds zero PII and can only be mutated by the verified Founder with `updatedAt == request.time`.
4. Every `/founderThreads/{threadId}` enforces `threadId == ownerId`. Regular users can only read, create, and update their own thread (`request.auth.uid == threadId`).
5. A regular user can never post a message with `senderRole: 'founder'`, spoof another user's `senderId`, read another user's thread/messages, or mutate historical messages.
6. Every `/founderThreads/{threadId}/messages/{messageId}` create must reference an existing parent thread, enforce `updatedAt == request.time` on the parent thread atomically (`getAfter`), and store voice references as bounded `audioId` strings (no base64 blobs in Firestore).
7. Every `/aiConversations/{convId}` and child message strictly enforces `ownerId == request.auth.uid` on reads, list queries, creates, updates, and deletes.
8. All timestamps (`createdAt`, `updatedAt`) are strictly verified against `request.time`.

## 2. Dirty Dozen Adversarial Payloads (Expected: PERMISSION_DENIED)
1. **Unverified Founder email spoof**: Auth token `email: "mudijoseph2@gmail.com"`, `email_verified: false` writing `/presence/founder`.
2. **Regular user Founder-role claim**: Creating `/founders/{attackerUid}` from client SDK.
3. **Self-assigned privilege shadow field**: Creating `/users/{uid}` with `{ ..., isFounder: true }`.
4. **Founder presence hijacking**: Non-Founder updating `/presence/founder` to `{ online: true }`.
5. **Cross-user thread creation**: User A creating `/founderThreads/{userB_uid}` with `ownerId: userB_uid`.
6. **Cross-user thread listing**: User A issuing unbounded list query on `/founderThreads`.
7. **Founder impersonation message**: User A creating message in own thread with `senderRole: "founder"`.
8. **Message sender spoofing**: User A creating message with `senderId: userB_uid`.
9. **Historical message tampering**: User A or Founder calling `update` on an existing message.
10. **Ghost field / Shadow update on thread**: User A updating `/founderThreads/{uid}` with `{ status: "resolved" }` or `{ extraField: "hack" }`.
11. **ID poisoning & resource exhaustion**: Creating message with 1500-char `messageId` or 10KB `text`.
12. **Stale client timestamp forgery**: Creating message with `createdAt` set to a past year instead of `request.time`.
