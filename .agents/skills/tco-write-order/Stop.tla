--------------------------- MODULE Stop ---------------------------
CONSTANT Mode
VARIABLES pc, order, copies, logged, running, other, edited, receipt
vars == <<pc, order, copies, logged, running, other, edited, receipt>>
AllRoutes == Mode \in {"current", "unfixed"}

Init ==
  /\ pc = "start" /\ order = "normal"
  /\ copies = "zero" /\ logged = FALSE /\ running = TRUE /\ other = FALSE /\ edited = FALSE
  /\ receipt = "none"

Upsert ==
  /\ pc \in {"start", "retry"} /\ logged' = TRUE
  /\ pc' = IF pc = "start" THEN "logged" ELSE "retryLogged"
  /\ UNCHANGED <<order, copies, running, other, edited, receipt>>

FailBefore ==
  /\ AllRoutes /\ pc = "logged" /\ pc' = "failed" /\ order' = "before"
  /\ UNCHANGED <<copies, logged, running, other, edited, receipt>>

ProjectConflict ==
  /\ AllRoutes /\ pc = "logged" /\ pc' = "blocked" /\ order' = "blocked"
  /\ UNCHANGED <<copies, logged, running, other, edited, receipt>>

\* The receipt is prepared just before the note is replaced. A retry that finds one does not copy again.
Copy ==
  /\ pc \in {"logged", "retryLogged"}
  /\ pc' = IF pc = "logged" THEN "copied" ELSE "retryCopied"
  /\ copies' = IF Mode = "fault" \/ receipt # "none" THEN copies ELSE IF copies = "zero" THEN "one" ELSE "two"
  /\ receipt' = IF Mode \in {"fault", "unfixed"} \/ receipt # "none" THEN receipt ELSE "pending"
  /\ UNCHANGED <<order, logged, running, other, edited>>

Confirm ==
  /\ pc \in {"copied", "retryCopied"} /\ receipt = "pending" /\ receipt' = "done"
  /\ UNCHANGED <<pc, order, copies, logged, running, other, edited>>

FailConfirm ==
  /\ Mode = "current" /\ pc = "copied" /\ receipt = "pending"
  /\ pc' = "failed" /\ order' = "unconfirmed"
  /\ UNCHANGED <<copies, logged, running, other, edited, receipt>>

TimerConflict ==
  /\ AllRoutes /\ pc \in {"copied", "blocked"} /\ receipt # "pending" /\ pc' = "failed"
  /\ order' = IF pc = "copied" THEN "after" ELSE order
  /\ UNCHANGED <<copies, logged, running, other, edited, receipt>>

ManualEdit ==
  /\ pc = "failed" /\ order = "after" /\ edited' = TRUE /\ order' = "edit"
  /\ UNCHANGED <<pc, copies, logged, running, other, receipt>>

StartOther ==
  /\ pc = "failed" /\ pc' = "retry" /\ other' = TRUE
  /\ UNCHANGED <<order, copies, logged, running, edited, receipt>>

\* The receipt goes once the timer is out.
Remove ==
  /\ pc \in {"copied", "retryCopied"} /\ receipt # "pending"
  /\ pc' = "end" /\ running' = FALSE /\ receipt' = "none"
  /\ UNCHANGED <<order, copies, logged, other, edited>>

Finish == pc = "end" /\ UNCHANGED vars
Next == Upsert \/ FailBefore \/ ProjectConflict \/ Copy \/ Confirm \/ FailConfirm \/ TimerConflict \/ ManualEdit \/ StartOther \/ Remove \/ Finish
Keep == (pc = "end") => (logged /\ copies = "one" /\ ~running /\ (other = (order # "normal")) /\ (edited = (order = "edit"))
        /\ receipt = "none")
====================================================================
