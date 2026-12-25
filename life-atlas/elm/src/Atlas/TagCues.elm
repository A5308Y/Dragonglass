module Atlas.TagCues exposing (Cue, decoder, encode, find, mentions)

{-| What a day's own data says about it, as cues for tag suggestions: calendar events, workouts
and sessions from Oura, and how someone felt. `Atlas.TagSuggestions` compares them with the tags.
-}

import Atlas.Calendar as Calendar
import Atlas.CheckIns as CheckIns
import Atlas.Day as Day exposing (Day, Range)
import Atlas.Sessions as Sessions exposing (Session)
import Atlas.Star as Star
import Atlas.Tags as Tags exposing (Span)
import Atlas.Zone as Zone exposing (Zone)
import Dict exposing (Dict)
import Json.Decode as D
import Json.Encode as E
import Set exposing (Set)


type alias Cue =
    { -- The same on every day it occurs, e.g. "event dinner with sam".
      key : String

    -- For reading, e.g. "“Dinner with Sam” in your calendar".
    , label : String

    -- What it is called; a tag named in here is suggested right away. Empty when a tag has to be
    -- learned from earlier days.
    , names : List String
    , span : Span
    }


type alias Input =
    { events : List Calendar.Event
    , sessions : List Session
    , checkIns : Maybe CheckIns.Input
    , zone : Zone

    -- Epoch ms. What starts later hasn't happened yet, so it says nothing about tags.
    , now : Int
    }


{-| The cues of every day in the range, by `Day.toInt`, each key once a day. Days without any are left out.
-}
find : Range -> Input -> Dict Int (List Cue)
find range input =
    let
        add ( day, cue ) =
            Dict.update (Day.toInt day) (Maybe.withDefault [] >> (::) cue >> Just)
    in
    List.concatMap (eventCues range input) input.events
        ++ List.concatMap (sessionCues input) input.sessions
        ++ (input.checkIns
                |> Maybe.map (\checkIns -> List.concatMap (feelingCues checkIns) (Day.days range))
                |> Maybe.withDefault []
           )
        |> List.filter (\( day, _ ) -> Day.inRange range day)
        |> List.foldr add Dict.empty
        |> Dict.map (\_ cues -> distinct cues)


distinct : List Cue -> List Cue
distinct cues =
    List.foldl
        (\cue ( seen, kept ) ->
            if Set.member cue.key seen then
                ( seen, kept )

            else
                ( Set.insert cue.key seen, cue :: kept )
        )
        ( Set.empty, [] )
        cues
        |> Tuple.second
        |> List.reverse


{-| An event's title, and each telling word in it, since "Dinner with Sam" and "Dinner at Luigi's"
have only the word in common.
-}
eventCues : Range -> Input -> Calendar.Event -> List ( Day, Cue )
eventCues range input event =
    let
        titleWords =
            wordsIn event.title

        cues span =
            { key = "event " ++ String.join " " titleWords
            , label = inCalendar event.title
            , names = [ event.title ]
            , span = span
            }
                :: (if List.length titleWords > 1 then
                        titleWords
                            |> List.filter telling
                            |> List.map (\word -> { key = "word " ++ word, label = inCalendar word, names = [], span = span })

                    else
                        []
                   )
    in
    case event.when of
        Calendar.Timed { start, end } ->
            if start > input.now then
                []

            else
                List.map (Tuple.pair (Zone.toLocal input.zone start).day) (cues (localSpan input.zone start end))

        Calendar.AllDay { first, last } ->
            Day.days range
                |> List.filter (\day -> Day.inRange { start = first, end = last } day && Zone.fromLocal input.zone day 0 <= input.now)
                |> List.concatMap (\day -> List.map (Tuple.pair day) (cues { start = Nothing, end = Nothing }))


inCalendar : String -> String
inCalendar title =
    "“" ++ title ++ "” in your calendar"


sessionCues : Input -> Session -> List ( Day, Cue )
sessionCues { zone } session =
    let
        span =
            localSpan zone session.start session.end

        name =
            String.toLower session.name

        named =
            { key = "session " ++ name, label = name ++ " in Oura", names = [ name ], span = span }
    in
    List.map (Tuple.pair session.day)
        (if session.kind == Sessions.Workout && session.brisk then
            [ named, { key = "workout", label = "a workout in Oura", names = [ "workout", "exercise", "sport" ], span = span } ]

         else
            [ named ]
        )


feelingCues : CheckIns.Input -> Day -> List ( Day, Cue )
feelingCues checkIns day =
    let
        cue key names =
            ( day, { key = "felt " ++ key, label = "you felt " ++ Star.label key, names = names, span = { start = Nothing, end = Nothing } } )

        when test value =
            Maybe.map test value |> Maybe.withDefault False
    in
    case CheckIns.dayMeans checkIns day of
        Just means ->
            (means.feelings
                -- Indifference says that nothing much was going on.
                |> List.filter ((/=) Star.neutral)
                |> List.map (\name -> cue name [ name ])
            )
                ++ (if when (\s -> s >= 4) means.stress then
                        [ cue "stressed" [ "stress", "stressed" ] ]

                    else
                        []
                   )
                ++ (if when (\m -> m <= 2) means.mood then
                        [ cue "low" [ "low mood" ] ]

                    else
                        []
                   )

        Nothing ->
            []


localSpan : Zone -> Int -> Int -> Span
localSpan zone start end =
    let
        clock =
            Zone.toLocal zone >> .minutes >> Tags.clockFromMinutes
    in
    { start = Just (clock start)
    , end =
        if clock start == clock end then
            Nothing

        else
            Just (clock end)
    }



-- WORDS


{-| Whether a cue names a tag: "sauna" and "sauna with tom" are both named in "Sauna with Tom".
-}
mentions : String -> Cue -> Bool
mentions tagType cue =
    let
        phrase text =
            " " ++ String.join " " (wordsIn text) ++ " "
    in
    not (List.isEmpty (wordsIn tagType))
        && List.any (\name -> String.contains (phrase tagType) (phrase name)) cue.names


{-| Lower-case words, in any alphabet with upper and lower case: `Char.isAlphaNum` only knows ASCII.
-}
wordsIn : String -> List String
wordsIn text =
    String.map
        (\c ->
            if Char.isDigit c || Char.toLower c /= Char.toUpper c then
                Char.toLower c

            else
                ' '
        )
        text
        |> String.words
        |> List.filter ((/=) "")


{-| Words that could say what an event is about.
-}
telling : String -> Bool
telling word =
    String.length word >= 4 && not (String.any Char.isDigit word) && not (Set.member word fillers)


fillers : Set String
fillers =
    Set.fromList [ "with", "from", "this", "that", "then", "about", "after", "before", "into", "over", "your", "einem", "einer", "eine", "einen", "nach", "oder", "beim", "über", "ohne", "zwischen" ]



-- JSON


encode : Dict Int (List Cue) -> E.Value
encode byDay =
    Dict.toList byDay
        |> E.list
            (\( day, cues ) ->
                E.object [ ( "day", Day.encode (Day.fromInt day) ), ( "cues", E.list encodeCue cues ) ]
            )


encodeCue : Cue -> E.Value
encodeCue cue =
    E.object
        [ ( "key", E.string cue.key )
        , ( "label", E.string cue.label )
        , ( "names", E.list E.string cue.names )
        , ( "time", E.string (Tags.spanInput cue.span) )
        ]


decoder : D.Decoder (Dict Int (List Cue))
decoder =
    D.list (D.map2 (\day cues -> ( Day.toInt day, cues )) (D.field "day" Day.decoder) (D.field "cues" (D.list cueDecoder)))
        |> D.map Dict.fromList


cueDecoder : D.Decoder Cue
cueDecoder =
    D.map4 Cue
        (D.field "key" D.string)
        (D.field "label" D.string)
        (D.field "names" (D.list D.string))
        (D.field "time" D.string
            |> D.map (Tags.parseSpan (Tags.clockFromMinutes 0) >> Result.withDefault { start = Nothing, end = Nothing })
        )
