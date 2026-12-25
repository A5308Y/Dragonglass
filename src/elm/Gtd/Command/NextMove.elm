module Gtd.Command.NextMove exposing (Command(..), encode)

{-| Commands owned by the "What to do next?" surface.
-}

import Gtd.Command as Base
import Json.Encode as Encode


type Command
    = QuickLook { energy : String, available : String, mode : String, contexts : List String }
    | Calm Bool
    | Take { checkInId : String, id : String }
    | Dismiss { checkInId : String, id : String }
    | Finish { checkInId : String, id : String }
      -- Opens an Action where it lives, instead of doing it here.
    | OpenPlace String
    | OpenLink String
    | OpenNoteLink String String
    | RankAgain
    | NewCheckIn
    | OpenFillIn
    | DismissFillIn


encode : Command -> Encode.Value
encode command =
    Base.encode
        (case command of
            QuickLook fields ->
                Base.QuickLook fields

            Calm on ->
                Base.Calm on

            Take fields ->
                Base.TakeSuggestion fields

            Dismiss fields ->
                Base.DismissSuggestion fields

            Finish fields ->
                Base.FinishSuggestion fields

            OpenPlace id ->
                Base.OpenSuggestion id

            OpenLink url ->
                Base.OpenLink url

            OpenNoteLink link sourcePath ->
                Base.OpenNoteLink link sourcePath

            RankAgain ->
                Base.RankAgain

            NewCheckIn ->
                Base.NewCheckIn

            OpenFillIn ->
                Base.OpenFillIn

            DismissFillIn ->
                Base.DismissFillIn
        )
