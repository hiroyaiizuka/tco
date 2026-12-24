--------------------------- MODULE Move ---------------------------
CONSTANT Mode
VARIABLES pc, order, src, dst, peer, note, result
vars == <<pc, order, src, dst, peer, note, result>>

Init ==
  /\ pc = "start" /\ order = "normal" /\ src = TRUE /\ dst = "empty"
  /\ peer = FALSE /\ note = "from" /\ result = "pending"

ToMonth ==
  /\ pc \in {"start", "retry"}
  /\ pc' = IF pc = "start" THEN "both" ELSE "retryBoth"
  /\ dst' = IF dst = "empty" THEN "copies" ELSE dst
  /\ UNCHANGED <<order, src, peer, note, result>>

FromMonth ==
  /\ pc \in {"both", "retryBoth"} /\ src' = FALSE
  /\ pc' = IF pc = "both" THEN "moved" ELSE "ready"
  /\ UNCHANGED <<order, dst, peer, note, result>>

Append ==
  /\ pc = "moved" /\ pc' = "appended" /\ peer' = TRUE
  /\ UNCHANGED <<order, src, dst, note, result>>

EditCopy ==
  /\ pc = "moved" /\ Mode = "current"
  /\ pc' = "appended" /\ order' = "refuse" /\ peer' = TRUE /\ dst' = "edited"
  /\ UNCHANGED <<src, note, result>>

Conflict ==
  /\ pc = "appended"
  /\ pc' = "undo" /\ order' = IF dst = "edited" THEN "refuse" ELSE "undo"
  /\ UNCHANGED <<src, dst, peer, note, result>>

UndoFrom ==
  /\ pc = "undo" /\ pc' = "restored" /\ src' = TRUE
  /\ UNCHANGED <<order, dst, peer, note, result>>

UndoTo ==
  /\ pc = "restored" /\ dst = "copies" /\ pc' = "retry" /\ dst' = "empty"
  /\ peer' = IF Mode = "fault" THEN FALSE ELSE peer
  /\ result' = "undone" /\ UNCHANGED <<order, src, note>>

Refuse ==
  /\ pc = "restored" /\ dst = "edited" /\ pc' = "retry" /\ result' = "partial"
  /\ UNCHANGED <<order, src, dst, peer, note>>

WriteNote ==
  /\ (pc = "ready" \/ (Mode = "current" /\ pc = "appended" /\ order = "normal"))
  /\ pc' = "end" /\ note' = "to" /\ result' = "ok"
  /\ UNCHANGED <<order, src, dst, peer>>

Finish == pc = "end" /\ UNCHANGED vars
Next == ToMonth \/ FromMonth \/ Append \/ EditCopy \/ Conflict \/ UndoFrom \/ UndoTo \/ Refuse \/ WriteNote \/ Finish
Keep == ((pc = "retry") => (peer /\ src /\ note = "from" /\
         ((dst = "empty" /\ result = "undone") \/ (dst = "edited" /\ result = "partial"))))
        /\ ((pc = "end") => (result = "ok" /\ peer /\ ~src /\ note = "to" /\
            dst = (IF order = "refuse" THEN "edited" ELSE "copies")))
====================================================================
