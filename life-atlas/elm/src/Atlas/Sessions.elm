module Atlas.Sessions exposing (Kind(..), Session, conditions, fromRecords, minutes, title)

{-| Workouts and guided or unguided sessions (meditation, breathing, a rest) as Oura records them.

Oura reports some workouts by itself, a longer walk for example, so a workout here isn't always one
that was started by hand.

-}

import Atlas.Day as Day exposing (Day)
import Atlas.Store exposing (Record)
import Atlas.Tags as Tags
import Atlas.Zone as Zone
import Dict exposing (Dict)
import Json.Decode as D


type Kind
    = Workout
      -- Meditation, breathing and relaxation sessions.
    | Mindful
      -- Naps, rests and body checks started in the app.
    | Resting


type alias Session =
    { kind : Kind
    , name : String

    -- What else Oura knows, for reading: "Moderate · 312 kcal · 4.2 km".
    , detail : String
    , day : Day

    -- Epoch ms.
    , start : Int
    , end : Int

    -- Minutes after midnight on the clock where it was, when Oura gives them.
    , endClock : Maybe Int

    -- A workout Oura calls moderate or hard.
    , brisk : Bool
    }


{-| Both collections' records together, by start. One without a day, a start or an end is left out.
-}
fromRecords : { workouts : List Record, sessions : List Record } -> List Session
fromRecords { workouts, sessions } =
    (List.filterMap workout workouts ++ List.filterMap session sessions)
        |> List.sortBy .start


workout : Record -> Maybe Session
workout record =
    let
        intensity =
            text "intensity" record
    in
    timed record
        (\day start end endClock ->
            { kind = Workout
            , name =
                case ( text "label" record, text "activity" record ) of
                    ( Just label, _ ) ->
                        label

                    ( Nothing, Just activity ) ->
                        title activity

                    _ ->
                        "Workout"
            , detail =
                [ Maybe.map title intensity
                , number "calories" record |> Maybe.map (\c -> String.fromInt (round c) ++ " kcal")
                , number "distance" record |> Maybe.andThen kilometres
                ]
                    |> List.filterMap identity
                    |> String.join " · "
            , day = day
            , start = start
            , end = end
            , endClock = endClock
            , brisk = intensity == Just "moderate" || intensity == Just "hard"
            }
        )


session : Record -> Maybe Session
session record =
    let
        kind =
            text "type" record |> Maybe.withDefault "session"
    in
    timed record
        (\day start end endClock ->
            { kind =
                if List.member kind [ "meditation", "breathing", "relaxation" ] then
                    Mindful

                else
                    Resting
            , name = title kind
            , detail = text "mood" record |> Maybe.map (\mood -> "felt " ++ mood) |> Maybe.withDefault ""
            , day = day
            , start = start
            , end = end
            , endClock = endClock
            , brisk = False
            }
        )


timed : Record -> (Day -> Int -> Int -> Maybe Int -> Session) -> Maybe Session
timed record build =
    let
        at name =
            text name record |> Maybe.andThen Zone.isoToMillis
    in
    Maybe.map3 (\day start end -> build day start end (text "end_datetime" record |> Maybe.andThen clock))
        (D.decodeValue (D.field "day" Day.decoder) record |> Result.toMaybe)
        (at "start_datetime")
        (at "end_datetime")
        |> Maybe.andThen
            (\s ->
                if s.end > s.start then
                    Just s

                else
                    Nothing
            )


{-| The wall-clock time in "2026-09-30T18:41:12+02:00", in minutes.
-}
clock : String -> Maybe Int
clock iso =
    Tags.clockFromString (String.slice 11 16 iso) |> Maybe.map Tags.clockMinutes


kilometres : Float -> Maybe String
kilometres metres =
    if metres < 100 then
        Nothing

    else
        let
            tenths =
                round (metres / 100)
        in
        Just (String.fromInt (tenths // 10) ++ "." ++ String.fromInt (modBy 10 tenths) ++ " km")


{-| Oura's names for reading: "strength\_training" and "strengthTraining" become "Strength training".
-}
title : String -> String
title name =
    let
        words =
            String.foldr
                (\c acc ->
                    if c == '_' then
                        " " ++ acc

                    else if Char.isUpper c then
                        " " ++ String.cons (Char.toLower c) acc

                    else
                        String.cons c acc
                )
                ""
                name
                |> String.words
                |> String.join " "
    in
    String.toUpper (String.left 1 words) ++ String.dropLeft 1 words


{-| Minutes of one kind, or `Nothing` when there was none.
-}
minutes : Kind -> List Session -> Maybe Int
minutes kind list =
    case List.filter (\s -> s.kind == kind) list of
        [] ->
            Nothing

        some ->
            Just (round (toFloat (List.sum (List.map (\s -> s.end - s.start) some)) / 60000))



-- CONDITIONS


{-| Yes/no facts per day for the sleep report, on the days the ring recorded (`known`):

  - at least 20 minutes of moderate or hard workouts;
  - such a workout that ended after 19:00;
  - any meditation, breathing or relaxation session.

A kind that never occurs is left out, since it may just not be shared or used.

-}
conditions : List Session -> List Day -> List { name : String, description : String, days : Dict Int Bool }
conditions all known =
    let
        byDay =
            List.foldl (\s -> Dict.update (Day.toInt s.day) (Maybe.withDefault [] >> (::) s >> Just)) Dict.empty all

        brisk =
            List.filter .brisk

        condition name description test =
            { name = name
            , description = description
            , days =
                known
                    |> List.map (\d -> ( Day.toInt d, test (Dict.get (Day.toInt d) byDay |> Maybe.withDefault []) ))
                    |> Dict.fromList
            }
    in
    [ condition "workout 20m+ (session)"
        "at least 20 minutes of workouts that Oura calls moderate or hard"
        (brisk >> minutes Workout >> Maybe.map (\m -> m >= 20) >> Maybe.withDefault False)
    , condition "evening workout (session)"
        "a moderate or hard workout that ended after 19:00"
        (brisk >> List.any (\s -> Maybe.withDefault 0 s.endClock > 19 * 60))
    , condition "meditation (session)"
        "a meditation, breathing or relaxation session in the Oura app"
        (List.any (\s -> s.kind == Mindful))
    ]
        |> List.filter (\c -> List.member True (Dict.values c.days))


text : String -> Record -> Maybe String
text field record =
    case D.decodeValue (D.field field D.string) record of
        Ok "" ->
            Nothing

        Ok value ->
            Just value

        Err _ ->
            Nothing


number : String -> Record -> Maybe Float
number field =
    D.decodeValue (D.field field D.float) >> Result.toMaybe
