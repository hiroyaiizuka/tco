---------------------------- MODULE ScopedStop ----------------------------
EXTENDS Sequences
CONSTANT Fault
VARIABLES pc, owner, saved, bSaved, shown, timers, run, sent, claim, done,
          logged, reservation, signal, reply, result, left, watch, inherited

world == <<owner, saved, bSaved, shown, watch, inherited>>
query == <<timers, run, sent>>
effects == <<claim, done, logged, reservation, signal>>
answer == <<reply, result, left>>
vars == <<pc, world, query, effects, answer>>

Init ==
  /\ pc = "timers" /\ owner = "A" /\ saved = {"iA"} /\ bSaved = FALSE
  /\ shown \in {"iA","-"}
  /\ watch = "-" /\ inherited = "-"
  /\ timers = {} /\ run = "-" /\ sent = "-"
  /\ claim = "-" /\ done = "-" /\ logged = "-" /\ reservation = "-" /\ signal = "-"
  /\ reply = "-" /\ result = "-" /\ left = {}

\* Only a saved B is allowed to become visible. While a write holds the
\* adapter queue a new owner can appear, but a second write cannot commit.
Gap == pc \notin {"end","readback"} \/ watch \in {"queued","logging","saving"}
PriorEnd ==
  /\ pc \in {"timers","runs"} /\ owner = "-" /\ "iA" \in saved
  /\ saved' = saved \ {"iA"} /\ shown' = IF shown = "iA" THEN "-" ELSE shown
  /\ UNCHANGED <<pc, owner, bSaved, query, effects, answer, watch, inherited>>
Exit ==
  /\ Gap /\ owner = "A" /\ owner' = "-"
  /\ watch' = IF pc \in {"send","resolve","inspect","claim"}
               THEN IF Fault = "noWatch" THEN "skipped" ELSE "queued"
               ELSE "-"
  /\ UNCHANGED <<pc, saved, bSaved, shown, query, effects, answer, inherited>>
ReserveStart ==
  /\ Gap /\ owner = "-" /\ owner' = "pending"
  /\ UNCHANGED <<pc, saved, bSaved, shown, query, effects, answer, watch, inherited>>
StartB ==
  /\ Gap /\ owner \in {"-","pending"} /\ owner' = "B"
  /\ UNCHANGED <<pc, saved, bSaved, shown, query, effects, answer, watch, inherited>>
\* Same instance and start, as opposed to SaveB with a fresh start.
Inherit ==
  /\ inherited = "-" /\ saved = {"iA"} /\ ~bSaved
  /\ \/ /\ owner = "A" /\ pc \in {"send","writing"} /\ owner' = "B"
        /\ inherited' = IF pc = "send" THEN "turn" ELSE "write"
     \/ /\ owner = "-" /\ pc = "retryWrite" /\ owner' = "pending" /\ inherited' = "reserve"
  /\ UNCHANGED <<pc, saved, bSaved, shown, query, effects, answer, watch>>
SaveB ==
  /\ Gap /\ owner # "A" /\ ~bSaved /\ inherited = "-" /\ pc \notin {"writing","retryWrite"} /\ bSaved' = TRUE
  /\ saved' \in {saved \cup {"iB"}, {"iB"}}
  /\ shown' \in {shown,"iB"}
  /\ UNCHANGED <<pc, owner, query, effects, answer, watch, inherited>>
RetireA ==
  /\ watch = "queued"
  /\ saved' = saved \ {"iA"} /\ shown' = IF shown = "iA" THEN "-" ELSE shown
  /\ IF "iA" \in saved \/ shown = "iA"
     THEN /\ watch' = "logging" /\ done' = "iA"
     ELSE /\ watch' = "absent" /\ UNCHANGED done
  /\ UNCHANGED <<pc, owner, bSaved, query, claim, logged, reservation, signal, answer, inherited>>
RecordEnd ==
  /\ watch = "logging" /\ watch' = "saving"
  /\ logged' = IF Fault = "noLog" THEN "-" ELSE done
  /\ UNCHANGED <<pc, owner, saved, bSaved, shown, query, claim, done, reservation, signal, answer, inherited>>
SaveDay ==
  /\ watch = "saving" /\ watch' = "complete"
  /\ saved' = IF Fault = "replaceDay" /\ shown # "iB" THEN {} ELSE saved
  /\ UNCHANGED <<pc, owner, bSaved, shown, query, effects, answer, inherited>>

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
     ELSE /\ Reject /\ UNCHANGED <<shown, done>>
          /\ saved' = IF Fault = "omitRestore" /\ inherited = "write" THEN {} ELSE saved
  /\ UNCHANGED <<owner, bSaved, query, logged, reservation, signal, result, left, watch, inherited>>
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
     ELSE /\ UNCHANGED <<done, logged, shown>>
          /\ saved' = IF Fault = "omitRetryRestore" /\ inherited = "reserve" THEN {} ELSE saved
  /\ UNCHANGED <<owner, bSaved, query, reservation, signal, result, left, watch, inherited>>
WrongTimer ==
  /\ Fault = "wrongTimer" /\ pc = "select" /\ shown = "iB"
  /\ pc' = "log" /\ done' = "iB"
  /\ UNCHANGED <<world, query, claim, logged, reservation, signal, answer>>
SaveLog ==
  /\ pc = "log" /\ pc' = "final" /\ logged' = done /\ claim' = "-"
  /\ saved' = IF Fault = "overwrite" THEN {} ELSE saved
  /\ UNCHANGED <<owner, bSaved, shown, query, done, reservation, signal, answer, watch, inherited>>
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
  /\ watch \in {"-","complete","absent","skipped"}
  /\ pc = "readback" /\ pc' = "end" /\ left' = saved
  /\ UNCHANGED <<world, query, effects, reply, result>>
Finish == pc = "end" /\ UNCHANGED vars
Next == Exit \/ PriorEnd \/ ReserveStart \/ StartB \/ Inherit \/ SaveB \/ RetireA \/ RecordEnd \/ SaveDay
        \/ ReadTimers \/ ReadRuns \/ Send
        \/ Resolve \/ Inspect \/ Claim \/ PrepareView \/ Select \/ Commit \/ FailIO
        \/ Retry \/ RetryCommit \/ WrongTimer \/ SaveLog \/ FinalInspect \/ MissingHandle
        \/ VerifyReply \/ ReadBack \/ Finish

StopA == (pc = "end" /\ owner = "A" /\ reply \notin {"badReply","internal_error","stop_failed"})
         => (signal = "A" /\ logged = "iA" /\ result = "ok")
ProtectRun == signal # "B"
ProtectReservation == reservation = "-" /\ claim # "B" /\ (pc = "end" => claim = "-")
ProtectTimer == done # "iB" /\ logged # "iB"
KeepSavedB == bSaved => ("iB" \in saved /\ (pc = "end" => "iB" \in left))
KeepInherited == inherited # "-" => ("iA" \in saved /\ done = "-" /\ logged = "-" /\ (pc = "end" => "iA" \in left))
WatchEnd == (pc = "end" /\ watch \notin {"-","absent"})
            => (watch = "complete" /\ done = "iA" /\ logged = "iA" /\ "iA" \notin left /\ signal = "-" /\ claim = "-")
Honest == result = "ok" => (reply = "ok" /\ sent = "A:iA:startA" /\ done = "iA" /\ logged = "iA")
Natural == (pc = "end" /\ owner = "-" /\ ~bSaved /\ done = "iA" /\ reply # "internal_error")
           => (logged = "iA" /\ "iA" \notin left)
Deferred == (pc = "end" /\ reply = "deferred_error" /\ owner = "-" /\ ~bSaved)
            => (done = "iA" /\ logged = "iA" /\ left = {} /\ result = "internal_error")
=============================================================================
