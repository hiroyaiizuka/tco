--------------------------- MODULE Touch ---------------------------
CONSTANT Mode
VARIABLES pc, order, disk, payload, live, fresh
vars == <<pc, order, disk, payload, live, fresh>>
AllRoutes == Mode \in {"current", "unfixed"}
Rewrites == Mode \in {"fault", "unfixed"}

Init ==
  /\ pc = "start" /\ order = "pending"
  /\ disk = FALSE /\ payload = FALSE /\ live = FALSE /\ fresh = FALSE

SaveFirst ==
  /\ pc = "start"
  /\ pc' = "saved" /\ order' = "first" /\ disk' = TRUE /\ live' = TRUE
  /\ UNCHANGED <<payload, fresh>>

ReadMonth ==
  /\ (pc = "saved" \/ (pc = "start" /\ AllRoutes))
  /\ pc' = "read" /\ payload' = (disk /\ Mode # "fault")
  /\ UNCHANGED <<order, disk, live, fresh>>

ReadMissing ==
  /\ pc = "start" /\ AllRoutes /\ pc' = "missing"
  /\ UNCHANGED <<order, disk, payload, live, fresh>>

ReadDenied ==
  /\ pc = "start" /\ AllRoutes
  /\ order' = "unreadable" /\ pc' = "end"
  /\ UNCHANGED <<disk, payload, live, fresh>>

PluginSave ==
  /\ pc \in {"missing", "read", "checked"} /\ ~live
  /\ pc' = IF pc = "missing" THEN "link" ELSE pc
  /\ order' = IF pc = "missing" THEN "new" ELSE IF pc = "read" /\ ~Rewrites THEN "recheck" ELSE "between"
  /\ disk' = TRUE /\ live' = TRUE /\ UNCHANGED <<payload, fresh>>

Exists ==
  /\ pc = "link" /\ pc' = "reread"
  /\ UNCHANGED <<order, disk, payload, live, fresh>>

ReadAgain ==
  /\ pc = "reread" /\ pc' = "read" /\ payload' = disk
  /\ UNCHANGED <<order, disk, live, fresh>>

\* The month is opened, then read again, before the append.
Check ==
  /\ pc = "read" /\ ~Rewrites /\ pc' = "checked" /\ payload' = disk
  /\ UNCHANGED <<order, disk, live, fresh>>

\* One trailing LF: every day in the file stays as it is.
Append ==
  /\ pc = "checked" /\ pc' = "written"
  /\ order' = IF live THEN order ELSE "last"
  /\ UNCHANGED <<disk, payload, live, fresh>>

\* Before #83 the month read earlier replaced the whole file.
Rename ==
  /\ pc = "read" /\ Rewrites /\ pc' = "written"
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
        \/ ReadAgain \/ Check \/ Append \/ Rename \/ Create \/ ReopenEarly \/ Notify \/ SaveLast \/ Recreate \/ Finish
Keep == (live => disk) /\ ((pc = "end" /\ order # "unreadable") => (live /\ fresh /\ disk))
====================================================================
