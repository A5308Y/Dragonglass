module Atlas.TagSuggestions exposing (Suggestion, encode, suggest)

{-| Tags worth recording for a day, guessed from the tags already recorded:
what usually happens on that weekday, and what happened often lately. Each
comes with the time it is usually recorded at, so one tap fills the dialog.
-}

import Atlas.Day as Day exposing (Day)
import Atlas.Tags as Tags exposing (Span, Tag)
import Atlas.Weekday as Weekday
import Dict exposing (Dict)
import Json.Encode as E
import Set exposing (Set)


type alias Suggestion =
    { tagType : String
    , span : Span

    -- Why it is suggested, e.g. "on 3 of the last 8 Fridays".
    , reason : String
    }


{-| How many same weekdays back count, and how many days count as lately.
-}
weeks : Int
weeks =
    8


recentDays : Int
recentDays =
    28


limit : Int
limit =
    5


{-| The tags to suggest for `day`, best first: recorded on at least two of
the last eight same weekdays, or on at least three of the last 28 days.
Types already recorded that day and the check-in tag are left out.
-}
suggest : String -> Day -> List Tag -> List Suggestion
suggest checkInTag day tags =
    let
        live =
            Tags.live tags

        taken =
            live
                |> List.filter (\t -> t.day == day)
                |> List.map .tagType
                |> Set.fromList
                |> Set.insert (Tags.normalizeType checkInTag)

        -- Tags from the weeks before the day, by type.
        byType : Dict String (List Tag)
        byType =
            live
                |> List.filter
                    (\t ->
                        let
                            back =
                                Day.diff t.day day
                        in
                        back >= 1 && back <= 7 * weeks && not (Set.member t.tagType taken)
                    )
                |> List.foldl (\t -> Dict.update t.tagType (Maybe.withDefault [] >> (::) t >> Just)) Dict.empty

        weekday =
            Day.weekday day

        candidate ( tagType, typed ) =
            let
                days =
                    typed |> List.map (.day >> Day.toInt) |> Set.fromList

                sameWeekday =
                    days |> Set.filter (\d -> Day.weekday (Day.fromInt d) == weekday) |> Set.size

                recent =
                    days |> Set.filter (\d -> Day.diff (Day.fromInt d) day <= recentDays) |> Set.size
            in
            if sameWeekday >= 2 || recent >= 3 then
                Just
                    ( sameWeekday * 4 + recent
                    , { tagType = tagType
                      , span = usualSpan typed
                      , reason =
                            if sameWeekday >= 2 then
                                "on " ++ String.fromInt sameWeekday ++ " of the last " ++ String.fromInt weeks ++ " " ++ Weekday.name weekday ++ "s"

                            else
                                "on " ++ String.fromInt recent ++ " of the last " ++ String.fromInt recentDays ++ " days"
                      }
                    )

            else
                Nothing
    in
    Dict.toList byType
        |> List.filterMap candidate
        |> List.sortBy (\( score, suggestion ) -> ( -score, suggestion.tagType ))
        |> List.take limit
        |> List.map Tuple.second


{-| The time a type is recorded at most often; among equals, the latest one's.
-}
usualSpan : List Tag -> Span
usualSpan typed =
    let
        counts =
            List.foldl (\t -> Dict.update (Tags.spanInput t.span) (Maybe.withDefault 0 >> (+) 1 >> Just)) Dict.empty typed

        weight t =
            ( Dict.get (Tags.spanInput t.span) counts |> Maybe.withDefault 0, Day.toInt t.day )
    in
    typed
        |> List.sortBy weight
        |> List.reverse
        |> List.head
        |> Maybe.map .span
        |> Maybe.withDefault { start = Nothing, end = Nothing }


encode : Suggestion -> E.Value
encode suggestion =
    E.object
        [ ( "type", E.string suggestion.tagType )
        , ( "time", E.string (Tags.formatSpan suggestion.span) )
        , ( "reason", E.string suggestion.reason )
        ]
