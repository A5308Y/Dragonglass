module Atlas.CheckIns exposing
    ( CheckIn
    , DayMeans
    , Input
    , dayMeans
    , dayOf
    , inputDecoder
    , moodRatings
    , parse
    , properties
    )

{-| Check-ins (`GTD/check-ins.json`): how someone felt at a moment, on 1–5 scales and on the star. Life Atlas only
reads the file; Dragonglass writes it. The mood check-ins from before there was one dialog (`Atlas.Moods`) come in
beside them.

The file follows the tags file's convention: `{ "schema": 1, "entries": [...] }`, each
entry with an `updatedAt`, deleted ones kept as tombstones (`deleted: true`). Entries
that don't read are skipped rather than failing the whole file.

Like meals, a check-in before 4:00 belongs to the evening before.

-}

import Atlas.Day as Day exposing (Day)
import Atlas.Moods as Moods exposing (Feeling, Mood)
import Atlas.Star as Star
import Atlas.Zone as Zone exposing (Zone)
import Json.Decode as D
import Json.Encode as E


type alias CheckIn =
    { time : Int

    -- `Nothing` where it wasn't answered.
    , energy : Maybe Int
    , tiredness : Maybe Int
    , mood : Maybe Int
    , stress : Maybe Int
    , feelings : List Feeling

    -- "15m", "1h", "2h" or "open": time until the next commitment.
    , available : String
    , hungry : Bool
    , thirsty : Bool
    , restless : Bool
    , note : String

    -- The title of what was chosen next, if anything.
    , chosen : Maybe String

    -- Only energy and time were asked, so the mood was carried over from the check-in before.
    , quick : Bool

    -- Made for its own sake, outside "What to do next?".
    , moment : Bool
    }


type alias Input =
    { checkIns : List CheckIn
    , moods : List Mood
    , zone : Zone
    }


{-| `{ text, moods, zone }`: Dragonglass's file as it is (empty without one), the mood check-ins,
and the time zone's eras around the days asked about.
-}
inputDecoder : D.Decoder Input
inputDecoder =
    D.map3 (\text moods zone -> { checkIns = parse text, moods = Moods.live moods, zone = zone })
        (D.field "text" D.string)
        (D.field "moods" (D.list Moods.decoder))
        (D.field "zone" Zone.decoder)


{-| Live check-ins, oldest first. A file that isn't JSON gives none.
-}
parse : String -> List CheckIn
parse text =
    D.decodeString (D.field "entries" (D.list (D.maybe entryDecoder))) text
        |> Result.withDefault []
        |> List.filterMap identity
        |> List.filterMap identity
        |> List.sortBy .time


{-| `Nothing` for a tombstone; fails (and is skipped) for an entry that doesn't read.
-}
entryDecoder : D.Decoder (Maybe CheckIn)
entryDecoder =
    D.oneOf [ D.field "deleted" D.bool, D.succeed False ]
        |> D.andThen
            (\deleted ->
                if deleted then
                    D.succeed Nothing

                else
                    D.map Just checkInDecoder
            )


checkInDecoder : D.Decoder CheckIn
checkInDecoder =
    D.field "at" D.string
        |> D.andThen
            (\at ->
                case Zone.isoToMillis at of
                    Just time ->
                        D.succeed (CheckIn time)
                            |> andMap (answer "energy")
                            |> andMap (answer "tiredness")
                            |> andMap (answer "mood")
                            |> andMap (answer "stress")
                            |> andMap Moods.feelingsDecoder
                            |> andMap (optional "available" D.string "")
                            |> andMap (optional "hungry" D.bool False)
                            |> andMap (optional "thirsty" D.bool False)
                            |> andMap (optional "restless" D.bool False)
                            |> andMap (optional "note" D.string "")
                            |> andMap (optional "chosen" (D.nullable (D.field "title" D.string)) Nothing)
                            |> andMap (optional "quick" D.bool False)
                            |> andMap (optional "moment" D.bool False)

                    Nothing ->
                        D.fail ("Not a time: " ++ at)
            )


{-| The file has a value for a scale that wasn't answered too, for Dragonglass's rules, and names it in `unsaid`.
-}
answer : String -> D.Decoder (Maybe Int)
answer field =
    D.map2
        (\value unsaid ->
            if List.member field unsaid then
                Nothing

            else
                Just value
        )
        (D.field field scale)
        (optional "unsaid" (D.list D.string) [])


scale : D.Decoder Int
scale =
    D.int
        |> D.andThen
            (\n ->
                if n >= 1 && n <= 5 then
                    D.succeed n

                else
                    D.fail "Off the 1–5 scale"
            )


optional : String -> D.Decoder a -> a -> D.Decoder a
optional field decoder fallback =
    D.oneOf [ D.field field decoder, D.succeed fallback ]


andMap : D.Decoder a -> D.Decoder (a -> b) -> D.Decoder b
andMap =
    D.map2 (|>)


{-| The day a check-in counts for: its local day, or the day before until 4:00.
-}
dayOf : Zone -> Int -> Day
dayOf zone time =
    let
        local =
            Zone.toLocal zone time
    in
    if local.minutes < 4 * 60 then
        Day.add -1 local.day

    else
        local.day


{-| Every mood someone actually gave, from both sources, oldest first. A quick look's mood is
left out: it only repeats the one before.
-}
moodRatings : List CheckIn -> List Mood -> List { time : Int, mood : Int }
moodRatings checkIns moods =
    List.filterMap (\c -> Maybe.map (\mood -> { time = c.time, mood = mood }) c.mood) (List.filter (not << .quick) checkIns)
        ++ List.map (\m -> { time = m.time, mood = m.mood }) moods
        |> List.sortBy .time


{-| `Nothing` for a scale that nobody answered that day.
-}
type alias DayMeans =
    { energy : Maybe Float
    , tiredness : Maybe Float
    , mood : Maybe Float
    , stress : Maybe Float

    -- The names of the feelings, each once.
    , feelings : List String
    }


{-| The day's averages, to one decimal; `Nothing` on a day without any check-in.
-}
dayMeans : Input -> Day -> Maybe DayMeans
dayMeans input day =
    let
        onDay list =
            List.filter (\c -> dayOf input.zone c.time == day) list

        checkIns =
            onDay input.checkIns

        given =
            onDay (moodRatings input.checkIns input.moods)

        mean list =
            if List.isEmpty list then
                Nothing

            else
                Just (toFloat (round (toFloat (List.sum list) / toFloat (List.length list) * 10)) / 10)
    in
    if List.isEmpty checkIns && List.isEmpty given then
        Nothing

    else
        Just
            { energy = mean (List.filterMap .energy checkIns)
            , tiredness = mean (List.filterMap .tiredness checkIns)
            , mood =
                -- A day of quick looks alone keeps the mood they carried over.
                if List.isEmpty given then
                    mean (List.filterMap .mood checkIns)

                else
                    mean (List.map .mood given)
            , stress = mean (List.filterMap .stress checkIns)
            , feelings = Moods.distinct (Moods.feelingNames (onDay input.moods) ++ Moods.feelingNames checkIns)
            }


{-| The daily-note properties: the day's averages, or `Nothing` (removed) without check-ins.
-}
properties : Maybe DayMeans -> List ( String, Maybe E.Value )
properties means =
    let
        value field =
            Maybe.andThen field means |> Maybe.map E.float
    in
    [ ( "atlas_energy", value .energy )
    , ( "atlas_tiredness", value .tiredness )
    , ( "atlas_mood", value .mood )
    , ( "atlas_stress", value .stress )
    , ( "atlas_feelings"
      , case Maybe.map .feelings means |> Maybe.withDefault [] of
            [] ->
                Nothing

            names ->
                Just (E.list (Star.label >> E.string) names)
      )
    ]
