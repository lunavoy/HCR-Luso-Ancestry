import { useCallback, useEffect, useRef, useState } from 'react'
import { getRegionSequence, type RegionSequence } from '../services/regionSequence'
export function useRegionSequence(documentId:string|undefined,revision:number|undefined) {
 const [sequence,setSequence]=useState<RegionSequence>()
 const [error,setError]=useState('')
 const generation=useRef(0)
 const lastRevision=useRef(revision)
 const reload=useCallback(async()=>{
  const version=++generation.current
  if(!documentId)return undefined
  try {const value=await getRegionSequence(documentId);if(!Array.isArray(value?.areas))return undefined;if(version===generation.current){setSequence(value);setError('')}return value}
  catch(e){if(version===generation.current)setError(e instanceof Error?e.message:'Falha ao carregar a sequência.');return undefined}
 },[documentId])
 useEffect(()=>{lastRevision.current=revision;setSequence(undefined);void reload();return()=>{generation.current++}},[reload])
 useEffect(()=>{if(revision!==undefined&&lastRevision.current!==revision){lastRevision.current=revision;void reload()}},[revision,reload])
 const apply=useCallback((value:RegionSequence)=>{generation.current++;setSequence(value);setError('')},[])
 return {sequence,reload,apply,error}
}
