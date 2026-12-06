module Gtd.Command.NextMove exposing (Command(..), encode)

{-| Commands owned by the "What to do next?" surface.
-}

import Gtd.Command as Base exposing (CheckInAnswers)
import Json.Encode as Encode


type Command
    = CheckIn CheckInAnswers
    | Take { checkInId : String, id : String }
    | Dismiss { checkInId : String, id : String }
    | RankAgain
    | NewCheckIn


encode : Command -> Encode.Value
encode command =
    Base.encode
        (case command of
            CheckIn answers ->
                Base.CheckIn answers

            Take fields ->
                Base.TakeSuggestion fields

            Dismiss fields ->
                Base.DismissSuggestion fields

            RankAgain ->
                Base.RankAgain

            NewCheckIn ->
                Base.NewCheckIn
        )
