--------------------------- MODULE Stop ---------------------------
CONSTANT Mode
VARIABLES pc, order, copies, logged, running, other, edited
vars == <<pc, order, copies, logged, running, other, edited>>

Init ==
  /\ pc = "start" /\ order = "normal"
  /\ copies = "zero" /\ logged = FALSE /\ running = TRUE /\ other = FALSE /\ edited = FALSE

Upsert ==
  /\ pc \in {"start", "retry"} /\ logged' = TRUE
  /\ pc' = IF pc = "start" THEN "logged" ELSE "retryLogged"
  /\ UNCHANGED <<order, copies, running, other, edited>>

FailBefore ==
  /\ Mode = "current" /\ pc = "logged" /\ pc' = "failed" /\ order' = "before"
  /\ UNCHANGED <<copies, logged, running, other, edited>>

ProjectConflict ==
  /\ Mode = "current" /\ pc = "logged" /\ pc' = "blocked" /\ order' = "blocked"
  /\ UNCHANGED <<copies, logged, running, other, edited>>

Copy ==
  /\ pc \in {"logged", "retryLogged"}
  /\ pc' = IF pc = "logged" THEN "copied" ELSE "retryCopied"
  /\ copies' = IF Mode = "fault" THEN copies ELSE IF copies = "zero" THEN "one" ELSE "two"
  /\ UNCHANGED <<order, logged, running, other, edited>>

TimerConflict ==
  /\ Mode = "current" /\ pc \in {"copied", "blocked"} /\ pc' = "failed"
  /\ order' = IF pc = "copied" THEN "after" ELSE order
  /\ UNCHANGED <<copies, logged, running, other, edited>>

ManualEdit ==
  /\ pc = "failed" /\ order = "after" /\ edited' = TRUE /\ order' = "edit"
  /\ UNCHANGED <<pc, copies, logged, running, other>>

StartOther ==
  /\ pc = "failed" /\ pc' = "retry" /\ other' = TRUE
  /\ UNCHANGED <<order, copies, logged, running, edited>>

Remove ==
  /\ pc \in {"copied", "retryCopied"} /\ pc' = "end" /\ running' = FALSE
  /\ UNCHANGED <<order, copies, logged, other, edited>>

Finish == pc = "end" /\ UNCHANGED vars
Next == Upsert \/ FailBefore \/ ProjectConflict \/ Copy \/ TimerConflict \/ ManualEdit \/ StartOther \/ Remove \/ Finish
Keep == (pc = "end") => (logged /\ copies = "one" /\ ~running /\ (other = (order # "normal")) /\ (edited = (order = "edit")))
====================================================================
