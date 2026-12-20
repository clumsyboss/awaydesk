import * as React from "react"
import { MessageCircleQuestionIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
} from "@/components/ui/card"
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@/components/ui/questionnaire"
import { Textarea } from "@/components/ui/textarea"
import { confirmations } from "@/core/confirmations"
import { clockTime, isTime, settledLabel } from "@/core/format"
import { hub } from "@/core/hub"
import type { Answers, ChatEvent, Question, QuestionOption } from "@/core/types"
import { cn } from "@/lib/utils"

type QuestionsEvent = Extract<ChatEvent, { kind: "questions" }>
type AnswerEvent = Extract<ChatEvent, { kind: "answer" }>

const answerName = (i: number) => `q${i}`
const noteName = (i: number) => `note${i}`

export function QuestionCard({
  sessionId,
  event,
  settled,
}: {
  sessionId: string
  event: QuestionsEvent
  settled?: AnswerEvent
}) {
  const confirm = useConfirm()
  const [sent, setSent] = React.useState(false)
  const questions = event.questions

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const answers: Answers = {}
    const notes: Record<string, string> = {}
    questions.forEach((q, i) => {
      const picked = form
        .getAll(answerName(i))
        .map((v) => String(v).trim())
        .filter(Boolean)
      answers[q.question] = q.multiSelect ? picked : (picked.at(-1) ?? "")
      const note = String(form.get(noteName(i)) ?? "").trim()
      if (note) notes[q.question] = note
    })
    if (!(await confirm(confirmations.answer(questions, answers)))) return
    if (
      hub.answerQuestions(sessionId, event.reqId, answers, notes, () =>
        setSent(false)
      )
    )
      setSent(true)
  }

  const leave = async () => {
    if (!(await confirm(confirmations.leaveUnanswered()))) return
    if (hub.answer(sessionId, event.reqId, false, () => setSent(false)))
      setSent(true)
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription className="flex items-center gap-1.5">
          <MessageCircleQuestionIcon
            className={cn("size-4", !settled && "text-amber-500")}
          />
          {questions.length > 1
            ? "Claude has some questions"
            : "Claude has a question"}
        </CardDescription>
        {!settled && (
          <CardAction>
            <Button variant="ghost" size="sm" disabled={sent} onClick={leave}>
              Don't answer
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {settled ? (
          <SettledAnswers questions={questions} settled={settled} />
        ) : (
          <Questionnaire onSubmit={submit}>
            {questions.length > 1 && <QuestionnaireProgress />}
            {questions.map((q, i) => (
              <QuestionItem key={i} index={i} question={q} />
            ))}
            <QuestionnaireActions>
              <QuestionnairePrevious />
              <QuestionnaireNext />
              <QuestionnaireSubmit disabled={sent}>Send</QuestionnaireSubmit>
            </QuestionnaireActions>
          </Questionnaire>
        )}
      </CardContent>
      {isTime(event.until) && !settled && (
        <CardFooter className="border-t py-2.5 text-xs text-muted-foreground">
          Goes back to the PC at {clockTime(event.until)} if you don't answer.
        </CardFooter>
      )}
    </Card>
  )
}

function QuestionItem({
  index,
  question: q,
}: {
  index: number
  question: Question
}) {
  const withPreview = q.options.filter((o) => o.preview)
  const [preview, setPreview] = React.useState<QuestionOption | undefined>(
    withPreview[0]
  )

  return (
    <QuestionnaireItem
      name={answerName(index)}
      multiple={!!q.multiSelect}
      required
    >
      {q.header && (
        <Badge variant="secondary" className="uppercase">
          {q.header}
        </Badge>
      )}
      <QuestionnaireTitle>{q.question}</QuestionnaireTitle>
      {q.multiSelect && (
        <QuestionnaireDescription>
          Pick any that apply.
        </QuestionnaireDescription>
      )}
      <QuestionnaireChoices>
        {q.options.map((o) => (
          <QuestionnaireChoice
            key={o.label}
            value={o.label}
            onChange={(e) => e.target.checked && o.preview && setPreview(o)}
          >
            <span className="font-medium">{o.label}</span>
            {o.description && (
              <QuestionnaireChoiceDescription>
                {o.description}
              </QuestionnaireChoiceDescription>
            )}
          </QuestionnaireChoice>
        ))}
        <QuestionnaireInput
          aria-label="Your own answer"
          placeholder="Or type your own answer"
        />
      </QuestionnaireChoices>
      {preview?.preview && (
        <figure className="flex flex-col gap-1">
          <figcaption className="text-xs text-muted-foreground">
            Preview: {preview.label}
          </figcaption>
          <pre className="max-h-72 overflow-auto rounded-lg border bg-muted p-2.5 font-mono text-xs leading-snug">
            {preview.preview}
          </pre>
        </figure>
      )}
      <Textarea
        name={noteName(index)}
        rows={1}
        className="min-h-10"
        placeholder="Add a note for Claude (optional)"
      />
      <QuestionnaireError />
    </QuestionnaireItem>
  )
}

function SettledAnswers({
  questions,
  settled,
}: {
  questions: Question[]
  settled: AnswerEvent
}) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="text-muted-foreground">{settledLabel(settled.how, true)}</p>
      {settled.answers &&
        questions.map((q) => {
          const a = settled.answers?.[q.question]
          if (a === undefined) return null
          return (
            <div key={q.question} className="flex flex-col gap-0.5">
              <span className="text-xs text-muted-foreground">
                {q.question}
              </span>
              <span>{Array.isArray(a) ? a.join(", ") : a}</span>
              {settled.notes?.[q.question] && (
                <span className="text-xs text-muted-foreground">
                  Note: {settled.notes[q.question]}
                </span>
              )}
            </div>
          )
        })}
    </div>
  )
}
