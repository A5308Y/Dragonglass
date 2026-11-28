module Atlas.Weather exposing
    ( Hour
    , MonthFile
    , Request
    , encodeRequest
    , filesDecoder
    , hourAt
    , hoursIn
    , lightDose
    , lux
    , merge
    , monthOfHour
    , parseFile
    , parseResponse
    , plan
    , serializeFile
    )

{-| Hourly solar radiation and cloud cover at home, from Open-Meteo (free, no
API key), for estimating how much light time outside brought.

Open-Meteo's `shortwave_radiation` is the global horizontal irradiance
averaged over the preceding hour, in W/m². Daylight carries about 110 lumen
per watt, so lux ≈ 110 × W/m²: an overcast noon (~150 W/m²) is about 16,000
lux, full summer sun (~850 W/m²) about 95,000. That is light on open ground;
shade, buildings and where you look all lower it, so treat the result as an
upper estimate.

-}

import Dict
import Json.Decode as D
import Json.Encode as E
import Atlas.Day as Day exposing (Day, Month, Range)
import Atlas.Sun exposing (Coordinates)
import Atlas.Timeline exposing (Interval)
import Atlas.Zone as Zone


{-| One hour from `start` (epoch ms, UTC hour boundary).
-}
type alias Hour =
    { start : Int
    , radiation : Float -- W/m², mean over the hour
    , cloudCover : Maybe Int -- percent
    }


lux : Hour -> Float
lux hour =
    110 * hour.radiation


hourMs : Int
hourMs =
    3600000


{-| The hour containing a moment, if there is data for it.
-}
hourAt : List Hour -> Int -> Maybe Hour
hourAt hours time =
    hours |> List.filter (\h -> h.start <= time && time < h.start + hourMs) |> List.head



-- REQUESTS


type alias Request =
    { url : String }


{-| The forecast API keeps about three months of past data; older days come
from the archive. Coordinates are rounded to two decimals (about a
kilometre), which is all the weather model resolves anyway.
-}
plan : Day -> Coordinates -> Range -> List Request
plan today home range =
    let
        recentFrom =
            Day.add -80 today

        url base part =
            { url =
                base
                    ++ "?latitude="
                    ++ round2 home.latitude
                    ++ "&longitude="
                    ++ round2 home.longitude
                    ++ "&hourly=shortwave_radiation,cloud_cover&timezone=GMT&start_date="
                    ++ Day.toString part.start
                    ++ "&end_date="
                    ++ Day.toString part.end
            }

        before ( a, b ) =
            if Day.toInt a <= Day.toInt b then
                [ { start = a, end = b } ]

            else
                []

        older =
            before ( range.start, minDay range.end (Day.add -1 recentFrom) )

        recent =
            before ( maxDay range.start recentFrom, range.end )
    in
    List.map (url "https://archive-api.open-meteo.com/v1/archive") older
        ++ List.map (url "https://api.open-meteo.com/v1/forecast") recent


encodeRequest : Request -> E.Value
encodeRequest request =
    E.object [ ( "url", E.string request.url ) ]


round2 : Float -> String
round2 x =
    String.fromFloat (toFloat (round (x * 100)) / 100)


minDay : Day -> Day -> Day
minDay a b =
    if Day.toInt a < Day.toInt b then
        a

    else
        b


maxDay : Day -> Day -> Day
maxDay a b =
    if Day.toInt a > Day.toInt b then
        a

    else
        b



-- RESPONSES


{-| The hours of an Open-Meteo response. Hours without a radiation value
(not yet in the archive) are left out.
-}
parseResponse : D.Value -> Result String (List Hour)
parseResponse value =
    let
        hourly =
            D.field "hourly"
                (D.map3 (\times radiation cloud -> { times = times, radiation = radiation, cloud = cloud })
                    (D.field "time" (D.list D.string))
                    (D.field "shortwave_radiation" (D.list (D.nullable D.float)))
                    (D.oneOf [ D.field "cloud_cover" (D.list (D.nullable D.int)), D.succeed [] ])
                )
    in
    case D.decodeValue hourly value of
        Ok h ->
            Ok
                (List.map3
                    (\time radiation cloud ->
                        -- "2026-10-03T12:00" (GMT) is the hour ending then.
                        Maybe.map2 (\end r -> { start = end - hourMs, radiation = r, cloudCover = cloud })
                            (Zone.isoToMillis (time ++ ":00Z"))
                            radiation
                    )
                    h.times
                    h.radiation
                    (h.cloud ++ List.repeat (List.length h.times) Nothing)
                    |> List.filterMap identity
                )

        Err err ->
            case D.decodeValue (D.field "reason" D.string) value of
                Ok reason ->
                    Err ("Open-Meteo: " ++ reason)

                Err _ ->
                    Err (D.errorToString err)


{-| The UTC month an hour is filed under.
-}
monthOfHour : Hour -> Month
monthOfHour hour =
    Day.monthOf (Day.fromInt (floor (toFloat hour.start / 86400000)))



-- MONTH FILES: Life Atlas/weather/YYYY-MM.json


type alias MonthFile =
    { month : Month, hours : List Hour }


{-| Fetched hours replace stored ones with the same start (forecast hours
become measured ones on a later sync); other stored hours are kept.
-}
merge : List Hour -> MonthFile -> MonthFile
merge fetched file =
    { file
        | hours =
            (file.hours ++ List.filter (\h -> monthOfHour h == file.month) fetched)
                |> List.map (\h -> ( h.start, h ))
                |> Dict.fromList
                |> Dict.values
    }


parseFile : Month -> String -> Result String MonthFile
parseFile month text =
    D.decodeString
        (D.field "schema" D.int
            |> D.andThen
                (\schema ->
                    if schema == 1 then
                        D.field "hours" (D.list (D.oneOf [ D.map Just hourDecoder, D.succeed Nothing ]))

                    else
                        D.fail "unknown schema"
                )
        )
        text
        |> Result.map (\hours -> { month = month, hours = List.filterMap identity hours |> List.sortBy .start })
        |> Result.mapError (\_ -> "Unrecognised weather file for " ++ Day.monthToString month)


hourDecoder : D.Decoder Hour
hourDecoder =
    D.map3 Hour
        (D.field "hour" D.string |> D.andThen (\s -> Zone.isoToMillis s |> Maybe.map D.succeed |> Maybe.withDefault (D.fail s)))
        (D.field "radiation" D.float)
        (D.field "cloud" (D.nullable D.int))


{-| One hour per line, keyed by the hour's start in UTC.
-}
serializeFile : MonthFile -> String
serializeFile file =
    let
        line h =
            E.encode 0
                (E.object
                    [ ( "hour", E.string (hourString h.start) )
                    , ( "radiation", E.float h.radiation )
                    , ( "cloud", Maybe.map E.int h.cloudCover |> Maybe.withDefault E.null )
                    ]
                )

        body =
            case file.hours of
                [] ->
                    "[]"

                hours ->
                    "[\n    " ++ String.join ",\n    " (List.map line hours) ++ "\n  ]"
    in
    "{\n  \"schema\": 1,\n  \"month\": " ++ E.encode 0 (Day.encodeMonth file.month) ++ ",\n  \"hours\": " ++ body ++ "\n}\n"


hourString : Int -> String
hourString ms =
    let
        local =
            Zone.toLocal Zone.utc ms
    in
    Day.toString local.day
        ++ "T"
        ++ String.padLeft 2 '0' (String.fromInt (local.minutes // 60))
        ++ ":00:00Z"


{-| `{ "2026-10": text, … }` → all hours in them; unreadable files are skipped,
so a damaged weather file only costs its own month.
-}
filesDecoder : D.Decoder (List Hour)
filesDecoder =
    D.keyValuePairs D.string
        |> D.map
            (List.concatMap
                (\( name, text ) ->
                    Day.monthFromString name
                        |> Maybe.andThen (\month -> parseFile month text |> Result.toMaybe)
                        |> Maybe.map .hours
                        |> Maybe.withDefault []
                )
            )


hoursIn : Interval -> List Hour -> List Hour
hoursIn interval =
    List.filter (\h -> h.start + hourMs > interval.start && h.start < interval.end)



-- LIGHT


{-| Estimated light from time spent outside, in kilolux-hours: each outside
minute counts with the outdoor illuminance of its hour. `Nothing` if an
outside stretch has no weather data.
-}
lightDose : List Hour -> List Interval -> Maybe Float
lightDose hours outside =
    let
        byStart =
            hours |> List.map (\h -> ( h.start, h )) |> Dict.fromList

        hourStarts interval =
            let
                first =
                    floor (toFloat interval.start / toFloat hourMs)

                last =
                    floor (toFloat (interval.end - 1) / toFloat hourMs)
            in
            List.range first last |> List.map (\i -> i * hourMs)

        contribution interval start =
            Dict.get start byStart
                |> Maybe.map
                    (\h ->
                        let
                            overlap =
                                min interval.end (start + hourMs) - max interval.start start
                        in
                        lux h * toFloat overlap / toFloat hourMs / 1000
                    )
    in
    outside
        |> List.filter (\i -> i.end > i.start)
        |> List.concatMap (\i -> List.map (contribution i) (hourStarts i))
        |> List.foldl (Maybe.map2 (+)) (Just 0)
