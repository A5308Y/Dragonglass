module TagSuggestionsTest exposing (suite)

import Atlas.Day as Day exposing (Day)
import Atlas.TagSuggestions as TagSuggestions
import Atlas.Tags as Tags exposing (Span, Tag)
import Expect
import Helpers exposing (day)
import Test exposing (Test, describe, test)


{-| A Friday.
-}
friday : Day
friday =
    day "2026-10-30"


span : String -> Span
span input =
    Tags.parseSpan (Tags.clockFromMinutes 0) input
        |> Result.withDefault { start = Nothing, end = Nothing }


{-| A tag `back` days before the Friday.
-}
tagged : String -> Int -> String -> Tag
tagged tagType back time =
    { id = tagType ++ String.fromInt back
    , tagType = tagType
    , day = Day.add (negate back) friday
    , span = span time
    , note = ""
    , updatedAt = back
    , deleted = False
    }


types : List Tag -> List String
types tags =
    TagSuggestions.suggest "nothing notable" friday tags |> List.map .tagType


suite : Test
suite =
    describe "Atlas.TagSuggestions"
        [ test "suggests what usually happens on that weekday, at its usual time" <|
            \_ ->
                TagSuggestions.suggest "nothing notable" friday [ tagged "alcohol" 7 "19-22", tagged "alcohol" 14 "19-22", tagged "alcohol" 21 "20:00" ]
                    |> Expect.equal
                        [ { tagType = "alcohol", span = span "19-22", reason = "on 3 of the last 8 Fridays" } ]
        , test "suggests what happened often lately" <|
            \_ ->
                TagSuggestions.suggest "nothing notable" friday [ tagged "caffeine" 1 "15:00", tagged "caffeine" 2 "15:00", tagged "caffeine" 5 "" ]
                    |> List.map .reason
                    |> Expect.equal [ "on 3 of the last 28 days" ]
        , test "leaves out rare tags, old ones and later ones" <|
            \_ ->
                types [ tagged "sauna" 3 "", tagged "sauna" 10 "", tagged "travel" 63 "", tagged "travel" 70 "", tagged "travel" 77 "", tagged "late meal" -1 "", tagged "late meal" -2 "", tagged "late meal" -3 "" ]
                    |> Expect.equal []
        , test "leaves out what the day already has and the check-in tag" <|
            \_ ->
                types [ tagged "alcohol" 0 "", tagged "alcohol" 7 "", tagged "alcohol" 14 "", tagged "nothing notable" 7 "", tagged "nothing notable" 14 "" ]
                    |> Expect.equal []
        , test "puts the weekday's habits first" <|
            \_ ->
                types
                    [ tagged "caffeine" 1 ""
                    , tagged "caffeine" 2 ""
                    , tagged "caffeine" 3 ""
                    , tagged "caffeine" 4 ""
                    , tagged "alcohol" 7 ""
                    , tagged "alcohol" 14 ""
                    ]
                    |> Expect.equal [ "alcohol", "caffeine" ]
        , test "ignores deleted tags" <|
            \_ ->
                types (List.map (\t -> { t | deleted = True }) [ tagged "alcohol" 7 "", tagged "alcohol" 14 "" ])
                    |> Expect.equal []
        ]
