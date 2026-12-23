module Gtd.Suggest exposing (contexts, projects)

{-| What to offer as one click while processing: the contexts used most, and the Projects
that sound like the Item. Only words are compared, here in the view: no model is asked.
-}

import Dict exposing (Dict)
import Gtd.ActionStatus as ActionStatus
import Gtd.Data exposing (Action, Project)
import Gtd.Id exposing (ProjectId)
import Gtd.ProjectStatus as ProjectStatus
import Set exposing (Set)


{-| The contexts most open Actions have, the most used first.
-}
contexts : Int -> List Action -> List String
contexts count actions =
    actions
        |> List.filter (.status >> ActionStatus.isOpen)
        |> List.filterMap .context
        |> List.foldl (\context -> Dict.update context (Maybe.withDefault 0 >> (+) 1 >> Just)) Dict.empty
        |> Dict.toList
        |> List.sortBy (\( context, uses ) -> ( negate uses, context ))
        |> List.take count
        |> List.map Tuple.first


{-| The Projects under way or in the Backlog whose name shares words with the Item, the
closest first. A word counts for more the fewer Projects have it, and in the Item's title
for more than in its text. One word shared only with the text is chance, so that needs two.
-}
projects : Int -> { title : String, text : String } -> List Project -> List ProjectId
projects count item all =
    let
        open =
            all
                |> List.filter (\project -> List.member (ProjectStatus.key project.status) [ "active", "backlog" ])
                |> List.map (\project -> ( project, words project.title ))

        frequency =
            List.foldl
                (\( _, names ) found -> Set.foldl (\name -> Dict.update name (Maybe.withDefault 0 >> (+) 1 >> Just)) found names)
                Dict.empty
                open

        titleWords =
            words item.title

        textWords =
            -- A long email repeats itself; its start says what it is about.
            words (String.left 4000 item.text)

        score ( project, names ) =
            let
                inTitle =
                    Set.filter (sharedWith titleWords) names

                inText =
                    Set.filter (sharedWith textWords) names
            in
            if Set.isEmpty inTitle && Set.size inText < 2 then
                Nothing

            else
                Just ( negate (3 * weight frequency inTitle + weight frequency inText), project.title, project.id )
    in
    open
        |> List.filterMap score
        |> List.sort
        |> List.take count
        |> List.map (\( _, _, id ) -> id)


weight : Dict String Int -> Set String -> Float
weight frequency names =
    Set.foldl (\name sum -> sum + 1 / toFloat (Dict.get name frequency |> Maybe.withDefault 1)) 0 names


{-| Whether one of the words is this one, or an inflection of it: “radiator” and “radiators”.
-}
sharedWith : Set String -> String -> Bool
sharedWith candidates name =
    Set.member name candidates
        || (String.length name >= 5 && List.any (inflectionOf name) (Set.toList candidates))


inflectionOf : String -> String -> Bool
inflectionOf left right =
    let
        ( shorter, longer ) =
            if String.length left <= String.length right then
                ( left, right )

            else
                ( right, left )
    in
    String.length shorter >= 5 && String.length longer - String.length shorter <= 2 && String.startsWith shorter longer


words : String -> Set String
words text =
    text
        |> String.toLower
        |> String.map
            (\char ->
                -- Not `Char.isAlpha`, which knows no umlauts.
                if Char.isDigit char || Char.toLower char /= Char.toUpper char then
                    char

                else
                    ' '
            )
        |> String.words
        |> List.filter (\word -> String.length word >= 3 && not (Set.member word commonWords) && String.toInt word == Nothing)
        |> Set.fromList


{-| Words that say nothing about a Project, in the two languages the vault is written in.
-}
commonWords : Set String
commonWords =
    """
    the and for with from that this have has had was were are not but you your our their his her its into onto over under
    about after before again all any can could should would will may more most new old next new one two get make made let
    see set out off per via how what when where which who why also than then them they there here just only been being
    der die das den dem des ein eine einen einem einer eines und oder aber mit von vom zum zur für auf aus bei nach über
    unter vor ist sind war hat haben wird werden kann nicht noch nur auch als wie was wer wenn dass sich wir ihr sie ich
    mein meine dein unser unsere neu neue neuen alle mal bitte
    project projekt idea idee note notiz
    """
        |> String.words
        |> Set.fromList
