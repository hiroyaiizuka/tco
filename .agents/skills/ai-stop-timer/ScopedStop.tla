---------------------------- MODULE ScopedStop ----------------------------
EXTENDS Sequences
CONSTANT Fault
VARIABLES pc, owner, saved, bSaved, shown, timers, run, sent, claim, done,
          logged, reservation, signal, reply, result, left

world == <<owner, saved, bSaved, shown>>
query == <<timers, run, sent>>
effects == <<claim, done, logged, reservation, signal>>
answer == <<reply, result, left>>
vars == <<pc, world, query, effects, answer>>

Init ==
  /\ pc = "timers" /\ owner = "A" /\ saved = {"iA"} /\ bSaved = FALSE
  /\ shown \in {"iA","-"}
  /\ timers = {} /\ run = "-" /\ sent = "-"
  /\ claim = "-" /\ done = "-" /\ logged = "-" /\ reservation = "-" /\ signal = "-"
  /\ reply = "-" /\ result = "-" /\ left = {}

\* Only a saved B is allowed to become visible. While a write holds the
\* adapter queue a new owner can appear, but a second write cannot commit.
Gap == pc \notin {"end","readback"}
Exit ==
  /\ Gap /\ owner = "A" /\ owner' = "-"
  /\ UNCHANGED <<pc, saved, bSaved, shown, query, effects, answer>>
ReserveStart ==
  /\ Gap /\ owner = "-" /\ owner' = "pending"
  /\ UNCHANGED <<pc, saved, bSaved, shown, query, effects, answer>>
StartB ==
  /\ Gap /\ owner \in {"-","pending"} /\ owner' = "B"
  /\ UNCHANGED <<pc, saved, bSaved, shown, query, effects, answer>>
SaveB ==
  /\ Gap /\ owner # "A" /\ ~bSaved /\ pc \notin {"writing","retryWrite"} /\ bSaved' = TRUE
  /\ saved' \in {saved \cup {"iB"}, {"iB"}}
  /\ shown' \in {shown,"iB"}
  /\ UNCHANGED <<pc, owner, query, effects, answer>>
RetireA ==
  /\ Gap /\ owner # "A" /\ claim = "-" /\ "iA" \in saved
  /\ saved' = saved \ {"iA"} /\ shown' = IF shown = "iA" THEN "-" ELSE shown
  /\ UNCHANGED <<pc, owner, bSaved, query, effects, answer>>

ReadTimers ==
  /\ pc = "timers" /\ timers' = saved /\ pc' = "runs"
  /\ UNCHANGED <<world, run, sent, effects, answer>>
ReadRuns ==
  /\ pc = "runs" /\ run' = IF owner = "pending" THEN "-" ELSE owner
  /\ pc' = "send"
  /\ UNCHANGED <<world, timers, sent, effects, answer>>
Settled == run # "A" /\ "iA" \notin timers
Conflict == run = "B" \/ timers # {"iA"}
Send ==
  /\ pc = "send"
  /\ IF Settled \/ Conflict \/ Fault = "disabled"
     THEN /\ pc' = "readback" /\ UNCHANGED sent
          /\ result' = IF Settled \/ Fault = "disabled" THEN "not_running" ELSE "run_replaced"
     ELSE /\ pc' = "resolve" /\ sent' = "A:iA:startA" /\ UNCHANGED result
  /\ UNCHANGED <<world, run, timers, effects, reply, left>>

Reject ==
  /\ pc' = "reply" /\ reply' = "run_replaced" /\ claim' = "-"
Advance(next) ==
  /\ pc' = next /\ UNCHANGED <<reply, claim>>
Owns == owner \in {"A","-"} /\ shown # "iB"
Exact == Owns /\ saved = {"iA"}
Resolve ==
  /\ pc = "resolve"
  /\ IF owner = "A" THEN Advance("inspect")
     ELSE IF owner = "-" /\ saved = {} /\ shown = "-"
          THEN /\ pc' = "reply" /\ reply' = "not_running" /\ UNCHANGED claim
          ELSE Reject
  /\ UNCHANGED <<world, query, done, logged, reservation, signal, result, left>>
Inspect ==
  /\ pc = "inspect"
  /\ IF Exact /\ owner = "A" THEN Advance("claim") ELSE Reject
  /\ UNCHANGED <<world, query, done, logged, reservation, signal, result, left>>
Claim ==
  /\ pc = "claim"
  /\ IF owner = "A"
     THEN /\ pc' = IF shown = "-" THEN "background" ELSE "select"
          /\ claim' = "A" /\ UNCHANGED reply
     ELSE Reject
  /\ UNCHANGED <<world, query, done, logged, reservation, signal, result, left>>
PrepareView ==
  /\ pc = "background" /\ pc' = "select"
  /\ UNCHANGED <<world, query, effects, answer>>
Select ==
  /\ pc = "select"
  /\ IF Exact THEN Advance("writing") ELSE Reject
  /\ UNCHANGED <<world, query, done, logged, reservation, signal, result, left>>

\* Revalidate after write. A mismatch restores the original rows before unlock.
Commit ==
  /\ pc = "writing"
  /\ IF Owns
     THEN /\ pc' = "log" /\ saved' = {} /\ shown' = "-" /\ done' = "iA"
          /\ UNCHANGED <<claim, reply>>
     ELSE /\ Reject /\ UNCHANGED <<saved, shown, done>>
  /\ UNCHANGED <<owner, bSaved, query, logged, reservation, signal, result, left>>
FailIO ==
  /\ pc \in {"writing","log"} /\ reply' = "internal_error"
  /\ IF pc = "writing" /\ owner = "-"
     THEN /\ pc' = "retry" /\ UNCHANGED claim
     ELSE /\ pc' = "reply" /\ claim' = "-"
  /\ UNCHANGED <<world, query, done, logged, reservation, signal, result, left>>
Retry ==
  /\ pc = "retry"
  /\ IF Exact THEN /\ pc' = "retryWrite" /\ UNCHANGED claim
     ELSE /\ pc' = "reply" /\ claim' = "-"
  /\ UNCHANGED <<world, query, done, logged, reservation, signal, answer>>
RetryCommit ==
  /\ pc = "retryWrite" /\ pc' = "reply" /\ claim' = "-" /\ reply' = "deferred_error"
  /\ IF Owns /\ Fault # "forget"
     THEN /\ done' = "iA" /\ logged' = "iA" /\ saved' = {} /\ shown' = "-"
     ELSE /\ UNCHANGED <<done, logged, saved, shown>>
  /\ UNCHANGED <<owner, bSaved, query, reservation, signal, result, left>>
WrongTimer ==
  /\ Fault = "wrongTimer" /\ pc = "select" /\ shown = "iB"
  /\ pc' = "log" /\ done' = "iB"
  /\ UNCHANGED <<world, query, claim, logged, reservation, signal, answer>>
SaveLog ==
  /\ pc = "log" /\ pc' = "final" /\ logged' = done /\ claim' = "-"
  /\ saved' = IF Fault = "overwrite" THEN {} ELSE saved
  /\ UNCHANGED <<owner, bSaved, shown, query, done, reservation, signal, answer>>
FinalInspect ==
  /\ pc = "final" /\ pc' = "reply"
  /\ IF Owns /\ saved = {}
     THEN /\ signal' = owner
          /\ reply' \in {"ok","badReply"}
     ELSE /\ signal' = IF Fault = "retarget" THEN owner ELSE "-"
          /\ reply' = "run_replaced"
  /\ reservation' = IF Fault = "reserve" /\ owner = "B" THEN "B" ELSE "-"
  /\ UNCHANGED <<world, query, claim, done, logged, result, left>>
MissingHandle ==
  /\ pc = "final" /\ owner = "A" /\ pc' = "reply" /\ reply' = "stop_failed"
  /\ UNCHANGED <<world, query, effects, result, left>>
VerifyReply ==
  /\ pc = "reply" /\ pc' = "readback"
  /\ result' = IF reply = "deferred_error" THEN "internal_error"
               ELSE IF reply = "badReply" THEN IF Fault = "trust" THEN "ok" ELSE "run_replaced"
               ELSE IF Fault = "swallow" /\ reply = "internal_error" THEN "ok" ELSE reply
  /\ UNCHANGED <<world, query, effects, reply, left>>
ReadBack ==
  /\ pc = "readback" /\ pc' = "end" /\ left' = saved
  /\ UNCHANGED <<world, query, effects, reply, result>>
Finish == pc = "end" /\ UNCHANGED vars
Next == Exit \/ ReserveStart \/ StartB \/ SaveB \/ RetireA \/ ReadTimers \/ ReadRuns \/ Send
        \/ Resolve \/ Inspect \/ Claim \/ PrepareView \/ Select \/ Commit \/ FailIO
        \/ Retry \/ RetryCommit \/ WrongTimer \/ SaveLog \/ FinalInspect \/ MissingHandle
        \/ VerifyReply \/ ReadBack \/ Finish

StopA == (pc = "end" /\ owner = "A" /\ reply \notin {"badReply","internal_error","stop_failed"})
         => (signal = "A" /\ logged = "iA" /\ result = "ok")
ProtectRun == signal # "B"
ProtectReservation == reservation = "-" /\ claim # "B" /\ (pc = "end" => claim = "-")
ProtectTimer == done # "iB" /\ logged # "iB"
KeepSavedB == bSaved => ("iB" \in saved /\ (pc = "end" => "iB" \in left))
Honest == result = "ok" => (reply = "ok" /\ sent = "A:iA:startA" /\ done = "iA" /\ logged = "iA")
Natural == (pc = "end" /\ owner = "-" /\ ~bSaved /\ done = "iA" /\ reply # "internal_error")
           => (logged = "iA" /\ "iA" \notin left)
Deferred == (pc = "end" /\ reply = "deferred_error" /\ owner = "-" /\ ~bSaved)
            => (done = "iA" /\ logged = "iA" /\ left = {} /\ result = "internal_error")
=============================================================================
