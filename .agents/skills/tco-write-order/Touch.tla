--------------------------- MODULE Touch ---------------------------
CONSTANT Mode
VARIABLES pc, order, disk, payload, live, fresh
vars == <<pc, order, disk, payload, live, fresh>>

Init ==
  /\ pc = "start" /\ order = "pending"
  /\ disk = FALSE /\ payload = FALSE /\ live = FALSE /\ fresh = FALSE

SaveFirst ==
  /\ pc = "start"
  /\ pc' = "saved" /\ order' = "first" /\ disk' = TRUE /\ live' = TRUE
  /\ UNCHANGED <<payload, fresh>>

ReadMonth ==
  /\ (pc = "saved" \/ (pc = "start" /\ Mode = "current"))
  /\ pc' = "read" /\ payload' = (disk /\ Mode # "fault")
  /\ UNCHANGED <<order, disk, live, fresh>>

ReadMissing ==
  /\ pc = "start" /\ Mode = "current" /\ pc' = "missing"
  /\ UNCHANGED <<order, disk, payload, live, fresh>>

ReadDenied ==
  /\ pc = "start" /\ Mode = "current"
  /\ order' = "unreadable" /\ pc' = "end"
  /\ UNCHANGED <<disk, payload, live, fresh>>

PluginSave ==
  /\ pc \in {"missing", "read"} /\ ~live
  /\ pc' = IF pc = "missing" THEN "link" ELSE "ready"
  /\ order' = IF pc = "missing" THEN "new" ELSE "between"
  /\ disk' = TRUE /\ live' = TRUE /\ UNCHANGED <<payload, fresh>>

Exists ==
  /\ pc = "link" /\ pc' = "reread"
  /\ UNCHANGED <<order, disk, payload, live, fresh>>

ReadAgain ==
  /\ pc = "reread" /\ pc' = "ready" /\ payload' = disk
  /\ UNCHANGED <<order, disk, live, fresh>>

Rename ==
  /\ pc \in {"ready", "read"} /\ pc' = "written"
  /\ order' = IF live THEN order ELSE "last"
  /\ disk' = payload
  /\ UNCHANGED <<payload, live, fresh>>

Create ==
  /\ pc = "missing" /\ pc' = "written" /\ order' = "create"
  /\ UNCHANGED <<disk, payload, live, fresh>>

ReopenEarly ==
  /\ pc = "written" /\ order = "between"
  /\ pc' = "opened" /\ order' = "reopen" /\ live' = disk
  /\ UNCHANGED <<disk, payload, fresh>>

Notify ==
  /\ pc \in {"written", "opened"}
  /\ pc' = IF order \in {"create", "last"} THEN "late" ELSE "merged"
  /\ live' = (live \/ disk)
  /\ UNCHANGED <<order, disk, payload, fresh>>

SaveLast ==
  /\ pc = "late" /\ pc' = "merged" /\ live' = TRUE /\ disk' = TRUE
  /\ UNCHANGED <<order, payload, fresh>>

Recreate ==
  /\ pc = "merged" /\ pc' = "end" /\ fresh' = disk
  /\ UNCHANGED <<order, disk, payload, live>>

Finish == pc = "end" /\ UNCHANGED vars
Next == SaveFirst \/ ReadMonth \/ ReadMissing \/ ReadDenied \/ PluginSave \/ Exists
        \/ ReadAgain \/ Rename \/ Create \/ ReopenEarly \/ Notify \/ SaveLast \/ Recreate \/ Finish
Keep == (live => disk) /\ ((pc = "end" /\ order # "unreadable") => (live /\ fresh /\ disk))
====================================================================
