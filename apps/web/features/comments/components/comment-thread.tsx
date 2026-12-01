"use client";

import { Fragment, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CornerDownRight, HelpCircle, Loader2, MessageCircleQuestion, MessageSquare, Pencil, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { ImproveWritingButton } from "@/features/ai/components/improve-writing-button";
import { ReplyBox } from "./reply-box";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState } from "@/components/shared/empty-state";
import { ROLE_LABELS, toRole } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { api, errorMessage } from "@/utils/api-client";
import { formatDateTime, initials } from "@/utils/format";
import { answersToApply, poAnswers } from "@/utils/po-answers";
import type { CommentWithAuthor } from "@/types";

import type { PoContext } from "@/features/requirements/components/po-questions";

import type { CaseText } from "./apply-answer-dialog";
import { CaseUpdatePrompt } from "./case-update-prompt";
import { OpenQuestionsPanel } from "./open-questions-panel";
import { RequirementQuestionItem, type RequirementQuestionGroup } from "./requirement-questions";
import { AttachmentGallery } from "@/features/executions/components/attachment-gallery";
import { AttachButton, PendingFiles, addFiles, commentPayload, pastedFiles } from "./comment-files";
import { MentionText, useMentions, type MentionablePerson } from "./mentions";

/**
 * QA ↔ developer discussion on a test case.
 *
 * Separate from the execution history above it: that log is immutable and only
 * QA writes to it, whereas this is a conversation anyone signed in may join.
 * Keeping them visually distinct is what stops a developer's "fixed in 1.4.3"
 * from reading like a test result.
 */
export function CommentThread({
  testCaseId,
  comments,
  currentUserId,
  canComment,
  canModerate,
  canAnswer = false,
  caseText,
  requirementQuestions = [],
  po,
  openQuestions,
  askOn,
  people = [],
}: {
  testCaseId: string;
  comments: CommentWithAuthor[];
  currentUserId: string;
  canComment: boolean;
  canModerate: boolean;
  /** An admin — a PO — who can answer questions. */
  canAnswer?: boolean;
  /**
   * The case's expected result and open questions, for those who edit cases:
   * then each new PO answer asks to be put into them.
   */
  caseText?: CaseText;
  /**
   * The PO questions on the requirements this case verifies: shown among
   * the comments, in time order — they are part of the same conversation.
   */
  requirementQuestions?: RequirementQuestionGroup[];
  /** Who may ask and answer the requirement questions. */
  po?: PoContext;
  /** The case's open questions, kept at the top of its discussion. */
  openQuestions?: { text: string | null; note: string | null; canEdit: boolean };
  /**
   * Where "Ask the PO" asks: on a requirement the case verifies — where its
   * open questions are kept — or, verifying none, on the case itself.
   */
  askOn?: { projectId: string; requirements: { id: string; code: string; openQuestions: string | null }[] };
  /** Who can read the discussion: "@" offers them, and their mentions stand out. */
  people?: MentionablePerson[];
}) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [improving, setImproving] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const composer = useRef<HTMLTextAreaElement>(null);
  // Nobody needs to mention themselves.
  const others = people.filter((person) => person.id !== currentUserId);
  const composerMentions = useMentions({ people: others, value: body, onChange: setBody, textareaRef: composer });

  // Asking the PO, not commenting: on this requirement, or (null) on the case.
  const [asking, setAsking] = useState<{ requirementId: string | null } | null>(null);
  const askRequirements = askOn?.requirements ?? [];
  const askingOn = askRequirements.find((requirement) => requirement.id === asking?.requirementId);

  /**
   * Ask the PO the open questions — as a question, so the answer can be
   * resolved and put into the case. On a requirement, its own questions.
   */
  function askOpenQuestions(questions: string) {
    if (!askOn) {
      // Those who don't ask the PO themselves: a comment, as before.
      setBody(`Could you clarify:\n${questions}`);
      composer.current?.focus();
      return;
    }
    const requirement =
      askRequirements.find((candidate) => candidate.openQuestions?.trim()) ?? askRequirements[0];
    setAsking({ requirementId: requirement?.id ?? null });
    setBody(`Could you clarify:\n${requirement?.openQuestions?.trim() || questions}`);
    composer.current?.focus();
    composer.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  function askAbout(requirementId: string) {
    const requirement = askRequirements.find((candidate) => candidate.id === requirementId);
    setAsking({ requirementId });
    if (requirement?.openQuestions?.trim()) setBody(`Could you clarify:\n${requirement.openQuestions.trim()}`);
  }
  const [posting, setPosting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // Your own post being changed, and its new text.
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const editBox = useRef<HTMLTextAreaElement>(null);
  const editMentions = useMentions({
    people: others,
    value: editing?.body ?? "",
    onChange: (next) => setEditing((current) => (current ? { ...current, body: next } : current)),
    textareaRef: editBox,
  });
  // The comment being replied to, and the reply.
  const [answering, setAnswering] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [answerFiles, setAnswerFiles] = useState<File[]>([]);
  const [sendingAnswer, setSendingAnswer] = useState(false);
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  // Each thread together: a comment, then the replies under it.
  const ordered = threaded(comments);
  // Each requirement question goes just before the first case thread that
  // started after it; the rest go last.
  const asked = requirementQuestions
    .flatMap(({ requirement, questions }) => questions.map((question) => ({ requirement, question })))
    .sort((a, b) => a.question.createdAt.localeCompare(b.question.createdAt));
  const askedBefore = new Map<string, typeof asked>();
  const roots = ordered.filter((comment) => !comment.answerToId || !byId.has(comment.answerToId));
  let next = 0;
  for (const root of roots) {
    const startedAt = new Date(root.createdAt).toISOString();
    const due: typeof asked = [];
    while (next < asked.length && asked[next]!.question.createdAt <= startedAt) due.push(asked[next++]!);
    if (due.length) askedBefore.set(root.id, due);
  }
  const askedLast = asked.slice(next);
  const renderAsked = (items: typeof asked) =>
    po
      ? items.map(({ requirement, question }) => (
          <RequirementQuestionItem
            key={question.id}
            testCaseId={testCaseId}
            caseText={caseText}
            question={question}
            openQuestions={requirement.openQuestions}
            po={po}
          />
        ))
      : null;
  const total = comments.length + asked.reduce((sum, item) => sum + 1 + item.question.replies.length, 0);
  // Question id → its latest answer, while the answer is not yet in the case.
  const toApply = caseText ? answersToApply(comments) : new Map<string, string>();
  // The prompts go at the end of their question's thread, so a reply after
  // the PO's answer ("Well noted") does not bury them mid-thread.
  const lastInThread = new Map<string, string>();
  for (const comment of ordered) lastInThread.set(comment.answerToId ?? comment.id, comment.id);
  const atThreadEnd = (questionId: string): [string, string] => [lastInThread.get(questionId) ?? questionId, questionId];
  const promptAfter = new Map([...toApply.keys()].map(atThreadEnd));
  // Answers already dealt with keep a quiet way to update the case from them.
  // The PO's answers in each thread: replies to a question, or the PO's
  // replies to anyone's comment.
  const answered = caseText ? poAnswers(comments) : new Map<string, CommentWithAuthor[]>();
  const quietAfter = new Map(
    [...answered.keys()].filter((questionId) => !toApply.has(questionId)).map(atThreadEnd),
  );
  const answersTo = (questionId: string) =>
    (answered.get(questionId) ?? []).map((c) => ({ author: c.author.name, body: c.body }));

  async function handleNoChange(questionId: string) {
    try {
      await api.post(`/api/comments/${questionId}/settle`, {});
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function handleAnswer(questionId: string) {
    const trimmed = answer.trim();
    if (!trimmed && answerFiles.length === 0) return;
    setSendingAnswer(true);
    try {
      await api.post(`/api/test-cases/${testCaseId}/comments`, commentPayload(trimmed, answerFiles, { replyToId: questionId }));
      setAnswer("");
      setAnswerFiles([]);
      setAnswering(null);
      toast.success("Replied — the people in this thread are notified");
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSendingAnswer(false);
    }
  }

  async function handlePost() {
    const trimmed = body.trim();
    if (!trimmed && files.length === 0) return;

    if (askingOn && files.length > 0) {
      toast.error("A question on a requirement can't carry files — remove them, or post them as a comment.");
      return;
    }

    setPosting(true);
    try {
      if (askingOn && askOn) {
        await api.post(`/api/projects/${askOn.projectId}/po-questions`, {
          requirementId: askingOn.id,
          body: trimmed,
        });
      } else {
        await api.post(
          `/api/test-cases/${testCaseId}/comments`,
          commentPayload(trimmed, files, { question: Boolean(asking) }),
        );
      }
      if (asking) toast.success("Asked — the PO is notified");
      setBody("");
      setFiles([]);
      setAsking(null);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPosting(false);
    }
  }

  async function handleEdit(comment: CommentWithAuthor) {
    if (!editing) return;
    const trimmed = editing.body.trim();
    if (!trimmed && !comment.attachments?.length) return;
    if (trimmed === comment.body) {
      setEditing(null);
      return;
    }
    setSavingEdit(true);
    try {
      await api.patch(`/api/comments/${comment.id}`, { body: trimmed });
      setEditing(null);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDelete(commentId: string) {
    setDeletingId(commentId);
    try {
      await api.delete(`/api/comments/${commentId}`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <Card id="discussion" className="scroll-mt-20">
      <CardHeader>
        <CardTitle className="text-base">Discussion</CardTitle>
        <CardDescription>
          {total === 0
            ? "Ask a question or report a fix — QA and developers both post here."
            : `${total} comment${total === 1 ? "" : "s"}`}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {openQuestions && (
          <OpenQuestionsPanel
            testCaseId={testCaseId}
            text={openQuestions.text}
            note={openQuestions.note}
            canEdit={openQuestions.canEdit}
            forPo={canAnswer}
            onAsk={canComment && !canAnswer ? askOpenQuestions : undefined}
          />
        )}
        {total === 0 ? (
          <EmptyState
            icon={MessageSquare}
            title="No comments yet"
            description="Use this to hand a failure back and forth without editing the test result."
          />
        ) : (
          <ol className="space-y-3">
            {ordered.map((comment) => {
              const withdrawn = Boolean(comment.deletedAt);
              const question = comment.kind === "QUESTION";
              const promptFor = promptAfter.get(comment.id);
              const mine = comment.author.id === currentUserId;
              const isEditing = editing?.id === comment.id;
              return (
                <Fragment key={comment.id}>
                {renderAsked(askedBefore.get(comment.id) ?? [])}
                <li className={cn("flex items-start gap-3", comment.answerToId && "ml-9")}>
                  <Avatar className="size-7 shrink-0">
                    {comment.author.image && (
                      <AvatarImage src={comment.author.image} alt="" />
                    )}
                    <AvatarFallback className="text-xs">
                      {initials(comment.author.name)}
                    </AvatarFallback>
                  </Avatar>

                  <div className="min-w-0 flex-1 space-y-1">
                    {/* One plain line: who, their role (it tells QA whether a
                        reply comes from the PO or engineering), when. */}
                    <p className="text-xs text-muted-foreground">
                      <span className="text-sm font-medium text-foreground">{comment.author.name}</span>
                      {" · "}
                      {ROLE_LABELS[toRole(comment.author.role)]}
                      {" · "}
                      {formatDateTime(comment.createdAt)}
                      {comment.kind === "ANSWER" && " · Answer"}
                      {comment.kind === "COMMENT" &&
                        comment.answerToId &&
                        (byId.get(comment.answerToId)?.kind === "QUESTION" ? " · Follow-up" : " · Reply")}
                      {comment.editedAt && !withdrawn && (
                        <span title={`Edited ${formatDateTime(comment.editedAt)}`}> · Edited</span>
                      )}
                    </p>
                    {withdrawn ? (
                      // A tombstone, not a gap: replies below this one still need
                      // something to point at.
                      <p className="text-sm italic text-muted-foreground">
                        This comment was deleted
                        {comment.deletedAt
                          ? ` · ${formatDateTime(comment.deletedAt)}`
                          : ""}
                      </p>
                    ) : isEditing ? (
                      <div className="space-y-2 pt-0.5">
                        <div className="relative">
                          <Textarea
                            ref={editBox}
                            autoFocus
                            rows={3}
                            value={editing.body}
                            disabled={savingEdit}
                            onChange={(event) => {
                              setEditing({ id: comment.id, body: event.target.value });
                              editMentions.track(event.target);
                            }}
                            onClick={(event) => editMentions.track(event.currentTarget)}
                            onKeyUp={editMentions.onKeyUp}
                            onBlur={editMentions.close}
                            onFocus={(event) => {
                              const end = event.currentTarget.value.length;
                              event.currentTarget.setSelectionRange(end, end);
                            }}
                            onKeyDown={(event) => {
                              if (editMentions.onKeyDown(event)) return;
                              if (event.key === "Escape") {
                                event.preventDefault();
                                setEditing(null);
                              } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                                event.preventDefault();
                                void handleEdit(comment);
                              }
                            }}
                            aria-label="Edit your comment"
                          />
                          {editMentions.menu}
                        </div>
                        <div className="flex items-center justify-end gap-2">
                          <Button variant="ghost" size="sm" disabled={savingEdit} onClick={() => setEditing(null)}>
                            Cancel
                          </Button>
                          <Button
                            size="sm"
                            disabled={savingEdit || (!editing.body.trim() && !comment.attachments?.length)}
                            onClick={() => void handleEdit(comment)}
                            title="Save (⌘/Ctrl+Enter) · Esc cancels"
                          >
                            {savingEdit && <Loader2 className="mr-2 size-4 animate-spin" />}
                            Save
                          </Button>
                        </div>
                        {comment.attachments && comment.attachments.length > 0 && (
                          <AttachmentGallery attachments={comment.attachments} />
                        )}
                      </div>
                    ) : (
                      <>
                        {comment.body && <MentionText body={comment.body} people={people} className="preserve-lines text-sm" />}
                        {comment.attachments && comment.attachments.length > 0 && (
                          <div className="pt-0.5">
                            <AttachmentGallery attachments={comment.attachments} />
                          </div>
                        )}
                      </>
                    )}
                    {question && !withdrawn && (
                      // Where the question stands, in one quiet line; only a
                      // question still waiting is coloured.
                      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                        <HelpCircle className="size-3.5" aria-hidden />
                        Question for {comment.questionTo?.name ?? "the PO"}
                        {" · "}
                        {comment.answeredAt ? (
                          "Answered"
                        ) : (
                          <span className="font-medium text-status-blocked">Waiting for an answer</span>
                        )}
                        {comment.settledAt && !toApply.has(comment.id) && (
                          <>
                            {" · "}
                            <span title={comment.settledBy ? `By ${comment.settledBy.name}` : undefined}>
                              {comment.settledChangedCase ? "Added to the case" : "No change to the case"}
                            </span>
                          </>
                        )}
                      </p>
                    )}
                    {!question && !withdrawn && comment.settledAt && !toApply.has(comment.id) && (
                      <p className="text-xs text-muted-foreground" title={comment.settledBy ? `By ${comment.settledBy.name}` : undefined}>
                        {comment.settledChangedCase ? "Answer added to the case" : "No change to the case"}
                      </p>
                    )}
                    {!withdrawn && !isEditing && (canComment || (question && canAnswer)) && answering !== comment.id && (
                      <Button
                        variant={question && canAnswer ? "outline" : "ghost"}
                        size="sm"
                        className={cn("mt-1 h-7", !(question && canAnswer) && "-ml-2 px-2 text-muted-foreground")}
                        onClick={() => {
                          setAnswering(comment.id);
                          setAnswer("");
                          setAnswerFiles([]);
                        }}
                      >
                        <CornerDownRight className="mr-1.5 size-3.5" />
                        {question && canAnswer ? "Answer" : "Reply"}
                      </Button>
                    )}
                  </div>

                  {!withdrawn && !isEditing && (canModerate || mine) && (
                    <div className="flex shrink-0 items-center">
                      {mine && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-7 text-muted-foreground hover:text-foreground"
                          onClick={() => setEditing({ id: comment.id, body: comment.body })}
                          aria-label="Edit your comment"
                          title="Edit"
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                        disabled={deletingId === comment.id}
                        onClick={() => handleDelete(comment.id)}
                        aria-label={`Delete comment by ${comment.author.name}`}
                        title="Delete"
                      >
                        {deletingId === comment.id ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="size-3.5" />
                        )}
                      </Button>
                    </div>
                  )}
                </li>
                {answering === comment.id && (
                  // Its own row under the comment, the thread's full width:
                  // beside the avatar and the delete button it was cramped.
                  <li>
                    <ReplyBox
                      value={answer}
                      onChange={setAnswer}
                      onSend={() => void handleAnswer(comment.id)}
                      onCancel={() => setAnswering(null)}
                      sending={sendingAnswer}
                      files={answerFiles}
                      onFilesChange={setAnswerFiles}
                      replyTo={comment.author.name}
                      people={others}
                      ariaLabel={question && canAnswer ? "Write the answer" : "Write a reply"}
                    />
                  </li>
                )}
                {!promptFor && quietAfter.has(comment.id) && caseText && byId.get(quietAfter.get(comment.id)!) && (
                  <CaseUpdatePrompt
                    quiet
                    testCaseId={testCaseId}
                    source={{ kind: "comment", questionId: quietAfter.get(comment.id)! }}
                    question={byId.get(quietAfter.get(comment.id)!)!.body}
                    answers={answersTo(quietAfter.get(comment.id)!)}
                    caseText={caseText}
                  />
                )}
                {promptFor && caseText && byId.get(promptFor) && (
                  // After the PO's latest answer: the confirmed rule belongs in
                  // the case, which is what testers, reports and the AI read.
                  <CaseUpdatePrompt
                    testCaseId={testCaseId}
                    source={{ kind: "comment", questionId: promptFor }}
                    question={byId.get(promptFor)!.body}
                    answers={answersTo(promptFor)}
                    caseText={caseText}
                    onNoChange={() => handleNoChange(promptFor)}
                  />
                )}
                </Fragment>
              );
            })}
            {renderAsked(askedLast)}
          </ol>
        )}

        {canComment && (
          <div className="space-y-2 border-t pt-4">
            {asking && (
              // A question, not a comment: the PO's answer can be resolved
              // and put into the case.
              <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-status-blocked/30 bg-status-blocked/5 py-1 pl-2 pr-1 text-xs">
                <MessageCircleQuestion className="size-3.5 text-status-blocked" aria-hidden />
                <span className="font-medium">Asking the PO</span>
                {askingOn ? (
                  <>
                    <span className="text-muted-foreground">about requirement</span>
                    {askRequirements.length > 1 ? (
                      <Select value={askingOn.id} onValueChange={askAbout} disabled={posting}>
                        <SelectTrigger className="h-6 w-auto gap-1 px-2 font-mono text-xs" aria-label="Requirement">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {askRequirements.map((requirement) => (
                            <SelectItem key={requirement.id} value={requirement.id} className="font-mono text-xs">
                              {requirement.code}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="font-mono">{askingOn.code}</span>
                    )}
                  </>
                ) : (
                  <span className="text-muted-foreground">about this test case</span>
                )}
                <button
                  type="button"
                  className="ml-auto rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
                  disabled={posting}
                  aria-label="Post as a comment instead"
                  title="Post as a comment instead"
                  onClick={() => setAsking(null)}
                >
                  <X className="size-3.5" />
                </button>
              </div>
            )}
            <div className="relative">
              <Textarea
                ref={composer}
                rows={3}
                value={body}
                onChange={(event) => {
                  setBody(event.target.value);
                  composerMentions.track(event.target);
                }}
                onClick={(event) => composerMentions.track(event.currentTarget)}
                onKeyUp={composerMentions.onKeyUp}
                onKeyDown={(event) => void composerMentions.onKeyDown(event)}
                onBlur={composerMentions.close}
                disabled={improving}
                onPaste={(event) => {
                  const pasted = pastedFiles(event);
                  if (pasted.length) setFiles(addFiles(files, pasted));
                }}
                placeholder={asking ? "Write your question for the PO…" : "Write a comment… Type @ to mention someone"}
                aria-label={asking ? "Write your question for the PO" : "Write a comment"}
                // Room at the bottom for the icons inside the box.
                className="pb-10"
              />
              {/* Inside the box, bottom-left — clear of the resize handle. */}
              <div className="absolute bottom-1.5 left-1.5 flex items-center">
                {/* A requirement's questions are text only. */}
                {!askingOn && (
                  <AttachButton compact files={files} onChange={setFiles} disabled={posting || improving} />
                )}
                <ImproveWritingButton
                  compact
                  text={body}
                  onChange={setBody}
                  disabled={posting}
                  onBusyChange={setImproving}
                />
              </div>
              {composerMentions.menu}
            </div>
            <PendingFiles files={files} onChange={setFiles} disabled={posting} />
            <div className="flex justify-end">
              <Button
                size="sm"
                onClick={handlePost}
                disabled={posting || improving || (!body.trim() && files.length === 0)}
              >
                {posting ? (
                  <Loader2 className="mr-2 size-4 animate-spin" />
                ) : (
                  <Send className="mr-2 size-4" />
                )}
                {asking ? "Ask the PO" : "Post comment"}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Each thread together, oldest thread first: a comment, then the replies
 * under it in the order they came. A reply whose comment is gone stands alone.
 */
function threaded(comments: CommentWithAuthor[]): CommentWithAuthor[] {
  const ids = new Set(comments.map((comment) => comment.id));
  const replies = new Map<string, CommentWithAuthor[]>();
  for (const comment of comments) {
    if (comment.answerToId && ids.has(comment.answerToId)) {
      replies.set(comment.answerToId, [...(replies.get(comment.answerToId) ?? []), comment]);
    }
  }
  return comments
    .filter((comment) => !comment.answerToId || !ids.has(comment.answerToId))
    .flatMap((root) => [root, ...(replies.get(root.id) ?? [])]);
}
