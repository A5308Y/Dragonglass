module Atlas.Sync exposing (Request, addedLater, encodeRequest, plan, syncWindow, windowFor)

{-| What to fetch on an import run.
-}

import Atlas.Day as Day exposing (Day, Range)
import Atlas.Store as Store exposing (Collection(..))
import Json.Encode as E


{-| One API call (before pagination).
-}
type alias Request =
    { collection : Collection
    , params : List ( String, String )
    }


{-| A first run fetches `initialDays` up to today. Later runs go back
`overlapDays` before the last sync, because Oura revises recent nights.
-}
syncWindow : { today : Day, lastSync : Maybe Day, initialDays : Int, overlapDays : Int } -> Range
syncWindow { today, lastSync, initialDays, overlapDays } =
    case lastSync of
        Nothing ->
            { start = Day.add -(initialDays - 1) today, end = today }

        Just last ->
            let
                fromLast =
                    Day.add -overlapDays last

                fromToday =
                    Day.add -overlapDays today
            in
            { start =
                if Day.toInt fromLast < Day.toInt fromToday then
                    fromLast

                else
                    fromToday
            , end = today
            }


{-| Collections that came after the first version: a vault with older data has none of them yet.
-}
addedLater : List Collection
addedLater =
    [ Workout, Session ]


{-| A collection's own window: the import's, but for one added later and not fetched before
(`backfilled` names those that were) it goes back to the first stored day, so the reports have as
much of it as of the nights.
-}
windowFor : { window : Range, firstStored : Maybe Day, backfilled : List Collection } -> Collection -> Range
windowFor { window, firstStored, backfilled } collection =
    case firstStored of
        Just first ->
            if List.member collection addedLater && not (List.member collection backfilled) && Day.toInt first < Day.toInt window.start then
                { window | start = first }

            else
                window

        Nothing ->
            window


{-| Heart rate is limited to a 30-day span per query; stay well below it.
-}
heartRateChunkDays : Int
heartRateChunkDays =
    7


plan : (Collection -> Range) -> List Request
plan rangeOf =
    Store.collections
        |> List.concatMap
            (\collection ->
                let
                    window =
                        rangeOf collection
                in
                case collection of
                    HeartRate ->
                        Day.chunk heartRateChunkDays window
                            |> List.map
                                (\part ->
                                    { collection = HeartRate
                                    , params =
                                        [ ( "start_datetime", Day.toString part.start ++ "T00:00:00+00:00" )
                                        , ( "end_datetime", Day.toString (Day.add 1 part.end) ++ "T00:00:00+00:00" )
                                        ]
                                    }
                                )

                    _ ->
                        -- Some endpoints treat end_date as exclusive; ask for one more day.
                        -- Extra records are still correct data and are stored as such.
                        [ { collection = collection
                          , params =
                                [ ( "start_date", Day.toString window.start )
                                , ( "end_date", Day.toString (Day.add 1 window.end) )
                                ]
                          }
                        ]
            )


encodeRequest : Request -> E.Value
encodeRequest request =
    E.object
        [ ( "collection", E.string (Store.collectionName request.collection) )
        , ( "params", E.object (List.map (Tuple.mapSecond E.string) request.params) )
        ]
