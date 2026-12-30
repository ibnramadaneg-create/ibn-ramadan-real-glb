# Security Specification — IBN RAMADAN AI

## 1. Data Invariants
1. **Strict Per-User Isolation:** Every document under `/users/{userId}` (profile, conversations, messages) can only be read, listed, created, updated, or deleted by the authenticated, email-verified user whose `request.auth.uid == userId`.
2. **PII Isolation:** `UserProfile` contains `email`, `displayName`, and `photoURL`. No other user or unauthenticated visitor can read or list `/users/{userId}`.
3. **Immutable Ownership & Lineage:** `uid`, `ownerId`, `id`, `conversationId`, `role`, and `createdAt` can never be changed after creation.
4. **Master Gate on Subcollections:** A `ConversationMessage` cannot be created unless the parent `Conversation` exists (or is created in the same atomic batch via `existsAfter`) and belongs to `request.auth.uid`.
5. **No Shadow Fields or Oversized Payloads:** Every `create` enforces `hasAll` + `hasOnly`, and every `update` enforces `isValid[Entity](incoming())` plus action-scoped `affectedKeys().hasOnly(...)`. Every string has strict `.size()` bounds.
6. **Temporal Integrity:** `createdAt` and `updatedAt` must equal `request.time`.

## 2. Adversarial Test Payloads ("Dirty Dozen")
1. **Unauthenticated read of `/users/u1/conversations`** → DENIED (`request.auth == null`).
2. **Cross-user read:** User `u2` reads `/users/u1/conversations/c1` → DENIED (`request.auth.uid != userId`).
3. **Cross-user list:** User `u2` lists `/users/u1/conversations` → DENIED.
4. **Unverified email spoof:** Authenticated user with `email_verified: false` writes `/users/u1` → DENIED.
5. **Identity spoofing on create:** User `u1` creates conversation with `ownerId: "u2"` → DENIED.
6. **Shadow field injection:** User `u1` creates conversation with extra field `isAdmin: true` → DENIED (`hasOnly`).
7. **ID poisoning:** User `u1` creates conversation with ID containing spaces or >128 chars → DENIED (`isValidId`).
8. **Value poisoning on update:** User `u1` updates `title` to a 500-char string or boolean → DENIED (`isValidConversation`).
9. **Ownership transfer on update:** User `u1` updates `ownerId` from `u1` to `u2` → DENIED (immutable field).
10. **Forged timestamp:** User `u1` creates message with `createdAt: "2020-01-01"` → DENIED (`request.time`).
11. **Orphaned message:** User `u1` creates message under non-existent `conversationId` → DENIED (`existsAfter`).
12. **Mutation of immutable message text/role:** User `u1` updates message `role` or `text` → DENIED (only `interrupted` flag update is allowed).
